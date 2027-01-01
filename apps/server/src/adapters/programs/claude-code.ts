import { chmod, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { defaultLiveDir } from '@software-factory/contract/spool'
import * as z from 'zod'
import { DEFAULT_PROGRAM, type LeadProgram } from '../../domains/leads/ports.ts'
import { STAMP_EVENT } from '../../domains/leads/story.ts'
import { err, ok, portError } from '../../kernel/result.ts'
import { LEAD_CONTAINER_PATHS } from '../../kernel/lead-layout.ts'
import { errorAttrs, reportLine } from '../../kernel/telemetry.ts'
import { CannotExecute, EXIT_TIMEOUT, runProcess, withStderr } from '../process.ts'
import { aboveStatusLine, accountDialogKeys, apiErrorAbove, atPrompt, inputBoxText } from './claude-code-screen.ts'
import { type ReadConfig, trustedFolders, trustFolder, type TrustFile } from './claude-code-trust.ts'

export interface ClaudeCodeOptions {
  /** the program the terminal runs; `claude`, a stub in tests */
  bin?: string
  /** a stand-in for the folder-trust step, for tests; unset, the server writes the entry into each account's config itself */
  pretrustBin?: string
  /** how that step reads a config file; tests stand in for a file that hangs or changes */
  readConfig?: ReadConfig
  /** the registry that maps an account to its config directory */
  accountsFile: string
  home: string
}

const Registry = z.object({ accounts: z.record(z.string(), z.object({ dir: z.string().nullable() })) })

/** The value after `--flag` in a program's arguments. */
const flagOf = (argv: readonly string[], flag: string): string | undefined => {
  const at = argv.indexOf(flag)
  return at >= 0 ? argv[at + 1] : undefined
}

/** The owner's skills no lead called in 723 sampled threads: a lead's listing carries their names only, and can still load any. */
const NAME_ONLY_SKILLS = [
  'analyze',
  'archify',
  'backend-audit',
  'backend-standard',
  'brain',
  'documents',
  'draw',
  'factory',
  'fin',
  'herdr',
  'home',
  'lenses',
  'mail',
  'maturation-cycle',
  'plan',
  'podcast',
  'router',
  'upgrade-deps',
]

/**
 * The hook events that carry what a lead or a chat's agent says and does (`domains/leads/live.ts` and `story.ts` read them).
 * `PreToolUse` says what runs now: a call of ten minutes is told by nothing else before it ends.
 */
const LIVE_EVENTS = [
  'MessageDisplay',
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PostCompact',
  'SubagentStart',
  'SubagentStop',
  'Interrupt',
] as const

const shellQuoted = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`

/**
 * A hook command that appends its input and a newline to the session's live file: shell built-ins, `cat`, `date` and `rm`
 * only, no `factory` and no `bun`. It prints nothing and exits 0.
 */
const liveCommand = (dir: string, append: string): string =>
  `[ -n "$FACTORY_SESSION" ] && { f=${shellQuoted(dir)}/"$FACTORY_SESSION".jsonl; ${append}; } 2>/dev/null; exit 0`

/** Claude Code waits for `MessageDisplay` whatever `async` says, one call at a time: a plain append, and no time of its own. */
const APPEND = `printf '%s\\n' "$(cat)" >>"$f"`

/**
 * Parallel tool calls append at once, and an input of some kilobytes leaves a shell in several writes that run into each
 * other's. So it is staged in a file of this process and appended by one `cat` of it, in one write up to `cat`'s block
 * (measured on macOS: whole at 200 KB, some broken at 1 MB, as a screenshot's answer can be). The reader skips and counts
 * such a line. Nobody waits for it. No hook input says when it was, so a line with the time follows each in the same write.
 */
const STAGED_APPEND = `t="$f.$$"; { cat; echo; date +'{"hook_event_name":"${STAMP_EVENT}","at":%s}'; } >"$t" && cat "$t" >>"$f"; rm -f "$t"`

/** The hooks that keep a session's live file. */
const liveHooks = (liveDir: string) => {
  const live = (append: string) => [
    { hooks: [{ type: 'command', command: liveCommand(liveDir, append), async: true, timeout: 1 }] },
  ]
  return Object.fromEntries(
    LIVE_EVENTS.map((event) => [event, live(event === 'MessageDisplay' ? APPEND : STAGED_APPEND)]),
  )
}

/**
 * A lead's `--settings`: a layer over the user's own settings, for this session only. It talks to no one, so it carries
 * neither the owner's memory index nor the output style written for his chats. Its hooks add to the user's own; with no
 * live directory (a lead host, whose files nobody reads) it has none.
 */
const leadSettings = (liveDir: string | null, compactWindow?: number): string =>
  JSON.stringify({
    ...(compactWindow === undefined ? {} : { autoCompactWindow: compactWindow }),
    autoMemoryEnabled: false,
    outputStyle: 'default',
    skillOverrides: Object.fromEntries(NAME_ONLY_SKILLS.map((skill) => [skill, 'name-only'])),
    ...(liveDir === null ? {} : { hooks: liveHooks(liveDir) }),
  })

/** The live files' directory, the owner's alone. A lead starts without it: only what it says is then lost. */
async function makeLiveDir(dir: string): Promise<void> {
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await chmod(dir, 0o700)
  } catch (error) {
    reportLine('warn', `the live files' directory ${dir} cannot be made`, 'leads.live_dir_failed', errorAttrs(error))
  }
}

/** A team member's or a chat agent's own arguments: its charter, the tools it is refused, its settings. */
const memberArgs = (
  member: {
    charter: string
    disallowedTools: readonly string[]
    settings?: Readonly<Record<string, unknown>>
    live?: true
  },
  liveDir: string,
): string[] => {
  const settings = member.live ? { ...member.settings, hooks: liveHooks(liveDir) } : member.settings
  return [
    '--append-system-prompt-file',
    member.charter,
    ...(member.disallowedTools.length > 0 ? ['--disallowedTools', ...member.disallowedTools] : []),
    ...(settings ? ['--settings', JSON.stringify(settings)] : []),
  ]
}

const expand = (dir: string, home: string): string => dir.replace(/^~(?=\/|$)/, home)

/** Each account's `.claude.json` (the default account's lies in the home, another's in its folder), the lead's marked. */
async function trustFiles(accountsFile: string, home: string, account: string): Promise<TrustFile[]> {
  const file = Bun.file(accountsFile)
  const accounts = (await file.exists())
    ? Registry.parse(JSON.parse(await file.text())).accounts
    : { default: { dir: null } }
  const pathOf = (dir: string | null): string => join(dir ? expand(dir, home) : home, '.claude.json')
  const lead = pathOf(accounts[account]?.dir ?? null)
  return Object.entries(accounts).map(([id, { dir }]) => ({
    account: id,
    path: pathOf(dir),
    lead: pathOf(dir) === lead,
  }))
}

/** The command in a container of a lead host: the image has it on PATH. */
const CONTAINER_BIN = 'claude'

// A next prompt it suggests is drawn in the input box and reads as the owner's draft: his next message is then held.
const NO_SUGGESTION = { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: 'false' }

/** Claude Code as a lead's program: the first profile, and the one a terminal without a `factory.program` label ran. */
export function claudeCode(options: ClaudeCodeOptions): LeadProgram {
  const bin = options.bin ?? 'claude'
  const liveDir = defaultLiveDir(options.home)

  /**
   * The program and its arguments; the prompt is last, and an empty one is left out. `--strict-mcp-config` with no
   * `--mcp-config` keeps every repo's `.mcp.json` and agent-file MCP server out of the lead: it works in whatever repo its
   * Issue names. A lead lists the skills leads do not call by name only and runs without auto
   * memory and in the default output style; a team member keeps every description, its memory and its style. A charter is appended to the system prompt, so it survives every clear, and the tools a session is
   * refused are refused by Claude Code itself, not by its words.
   */
  const argv = (input: {
    /** in a container of a lead host */
    contained?: true
    tier: string
    effort: string
    prompt: string
    session?: string
    compactWindow?: number
    member?: {
      charter: string
      disallowedTools: readonly string[]
      settings?: Readonly<Record<string, unknown>>
      live?: true
    }
  }): string[] => [
    input.contained ? CONTAINER_BIN : bin,
    '--dangerously-skip-permissions',
    '--model',
    input.tier,
    '--effort',
    input.effort,
    '--strict-mcp-config',
    ...(input.member
      ? memberArgs(input.member, liveDir)
      : ['--settings', leadSettings(input.contained ? null : liveDir, input.compactWindow)]),
    ...(input.session ? ['--resume', input.session] : []),
    // `--disallowedTools` takes every word after it: the prompt is set off as an argument, never read as a tool's name
    ...(input.prompt ? (input.member ? ['--', input.prompt] : [input.prompt]) : []),
  ]

  const resume = (input: Parameters<LeadProgram['resume']>[0], contained?: true): string[] => {
    const { tier, effort, prompt, session, earlier, member, compactWindow } = input
    // What the session ran on: a finished terminal's own arguments, so a changed role table never switches a resumed lead.
    // A chat's agent is resumed for the seat it is given: a terminal a failed resume left behind must not override it.
    const ranOn = member
      ? undefined
      : earlier.map((args) => ({ tier: flagOf(args, '--model'), effort: flagOf(args, '--effort') })).find((r) => r.tier)
    return argv({
      ...(contained ? { contained } : {}),
      tier: ranOn?.tier ?? tier,
      effort: ranOn?.effort ?? effort,
      prompt,
      session,
      ...(member ? { member } : {}),
      ...(compactWindow === undefined ? {} : { compactWindow }),
    })
  }

  return {
    id: DEFAULT_PROGRAM,
    start: (input) => argv(input),
    members: true,
    resume: (input) => resume(input),
    container: {
      start: (input) => argv({ ...input, contained: true }),
      resume: (input) => resume(input, true),
      environment: async (account) =>
        ok({
          CLAUDE_CONFIG_DIR: LEAD_CONTAINER_PATHS.account,
          CLAUDE_ACCOUNT_PICKED: account,
          ...NO_SUGGESTION,
        }),
      runs: (args) => args[0] === CONTAINER_BIN,
    },

    /** The account's `CLAUDE_CONFIG_DIR` (absent for the default account, never empty) and the account the picker chose. */
    async environment(account) {
      let dir: string | null = null
      const file = Bun.file(options.accountsFile)
      if (await file.exists()) {
        let registry: z.infer<typeof Registry>
        try {
          registry = Registry.parse(JSON.parse(await file.text()))
        } catch (cause) {
          return err(portError('refused', `the account registry ${options.accountsFile} is unusable: ${String(cause)}`))
        }
        const entry = registry.accounts[account]
        // `default` is the account with no config directory of its own (what the stub seat gives until capacity brings real ones).
        if (!entry && account !== 'default') {
          return err(portError('refused', `account ${account} is not in the registry ${options.accountsFile}`))
        }
        dir = entry?.dir ?? null
      } else if (account !== 'default') {
        return err(portError('refused', `account ${account}: no registry at ${options.accountsFile}`))
      }
      return ok({
        ...(dir ? { CLAUDE_CONFIG_DIR: expand(dir, options.home) } : {}),
        CLAUDE_ACCOUNT_PICKED: account,
        ...NO_SUGGESTION,
      })
    },

    async prepare({ cwd, account, timeoutMs }) {
      await makeLiveDir(liveDir)
      if (!options.pretrustBin) {
        let files: TrustFile[]
        try {
          files = await trustFiles(options.accountsFile, options.home, account)
        } catch (cause) {
          return err(
            portError('gone', `trust entry for account ${account} failed at read: account registry: ${String(cause)}`),
          )
        }
        return trustFolder({
          cwd,
          files,
          timeoutMs,
          ...(options.readConfig ? { read: options.readConfig } : {}),
        })
      }
      let result: Awaited<ReturnType<typeof runProcess>>
      try {
        // Its stderr names why a path could not be trusted: without it a start that failed here (a lead lost for good) says only "exited 1".
        // Its own process group: a kill at the time limit takes what the script started with it.
        result = await runProcess(withStderr([options.pretrustBin, ...trustedFolders(cwd)]), timeoutMs, { group: true })
      } catch (error) {
        if (error instanceof CannotExecute) return err(portError('refused', error.message))
        throw error
      }
      if (result.exitCode === 0) return ok(undefined)
      const said = result.stdout.trim().split('\n').slice(-3).join('; ').slice(0, 400)
      const ended =
        result.exitCode === EXIT_TIMEOUT
          ? `did not finish in ${Math.round(timeoutMs / 1000)} s`
          : `exited ${result.exitCode}`
      const failure = `${options.pretrustBin} ${ended} for ${cwd}${said ? `: ${said}` : ''}`
      // The shell that folds stderr in answers 126/127 for a program it cannot run, which a retry cannot fix.
      return err(portError(result.exitCode === 126 || result.exitCode === 127 ? 'refused' : 'gone', failure))
    },

    runs: (args) => args[0] === bin,
    atPrompt,
    boxText: inputBoxText,
    withoutStatus: aboveStatusLine,
    apiErrorPrompt(screen) {
      if (apiErrorAbove(screen) === null || !atPrompt(screen, { pressOnly: true })) return 'none'
      return inputBoxText(screen) === '' ? 'empty' : 'draft'
    },
    apiErrorLine: apiErrorAbove,
    submitKeys: ['enter'],
    // Claude Code keeps `caffeinate` below itself while a turn runs, at the wall too: it is no tool at work.
    helpers: ['caffeinate'],
    // A lead moved to another of the owner's accounts copies its session there and goes on.
    startAnswer: accountDialogKeys,
    // The hook (`apps/cli/src/hook.ts`) maps Claude Code's hook events onto these.
    events: ['session_started', 'turn_started', 'turn_ended', 'limit_stop', 'api_error', 'session_ended'],

    /** Each account's `projects` directory, from the registry; the default account's is `~/.claude`. */
    async transcriptDirs() {
      const dirs = [join(options.home, '.claude', 'projects')]
      const file = Bun.file(options.accountsFile)
      if (!(await file.exists())) return dirs
      try {
        const registry = Registry.parse(JSON.parse(await file.text()))
        for (const entry of Object.values(registry.accounts)) {
          if (entry.dir) dirs.push(join(expand(entry.dir, options.home), 'projects'))
        }
      } catch {
        // an unusable registry names no further directory
      }
      return dirs
    },
  }
}
