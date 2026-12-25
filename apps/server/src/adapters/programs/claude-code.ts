import { join } from 'node:path'
import * as z from 'zod'
import { DEFAULT_PROGRAM, type LeadProgram } from '../../domains/leads/ports.ts'
import { err, ok, portError } from '../../kernel/result.ts'
import { CannotExecute, EXIT_TIMEOUT, runProcess, withStderr } from '../process.ts'
import { accountDialogKeys, apiErrorAbove, atPrompt, inputBoxText } from './claude-code-screen.ts'
import { type ReadConfig, trustFolder, type TrustFile } from './claude-code-trust.ts'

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
 * A lead's `--settings`: a layer over the user's own settings, for this session only. It talks to no one, so it carries
 * neither the owner's memory index nor the output style written for his chats.
 */
const LEAD_SETTINGS = JSON.stringify({
  autoMemoryEnabled: false,
  outputStyle: 'default',
  skillOverrides: Object.fromEntries(NAME_ONLY_SKILLS.map((skill) => [skill, 'name-only'])),
})

/** A team member's or a chat agent's own arguments: its charter, the tools it is refused, its settings. */
const memberArgs = (member: {
  charter: string
  disallowedTools: readonly string[]
  settings?: Readonly<Record<string, unknown>>
}): string[] => [
  '--append-system-prompt-file',
  member.charter,
  ...(member.disallowedTools.length > 0 ? ['--disallowedTools', ...member.disallowedTools] : []),
  ...(member.settings ? ['--settings', JSON.stringify(member.settings)] : []),
]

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

/** Claude Code as a lead's program: the first profile, and the one a terminal without a `factory.program` label ran. */
export function claudeCode(options: ClaudeCodeOptions): LeadProgram {
  const bin = options.bin ?? 'claude'

  /**
   * The program and its arguments; the prompt is last, and an empty one is left out. `--strict-mcp-config` with no
   * `--mcp-config` keeps every repo's `.mcp.json` and agent-file MCP server out of the lead: it works in whatever repo its
   * Issue names. A lead lists the skills leads do not call by name only and runs without auto
   * memory and in the default output style; a team member keeps every description, its memory and its style. A charter is appended to the system prompt, so it survives every clear, and the tools a session is
   * refused are refused by Claude Code itself, not by its words.
   */
  const argv = (input: {
    tier: string
    effort: string
    prompt: string
    session?: string
    member?: { charter: string; disallowedTools: readonly string[]; settings?: Readonly<Record<string, unknown>> }
  }): string[] => [
    bin,
    '--dangerously-skip-permissions',
    '--model',
    input.tier,
    '--effort',
    input.effort,
    '--strict-mcp-config',
    ...(input.member ? memberArgs(input.member) : ['--settings', LEAD_SETTINGS]),
    ...(input.session ? ['--resume', input.session] : []),
    // `--disallowedTools` takes every word after it: the prompt is set off as an argument, never read as a tool's name
    ...(input.prompt ? (input.member ? ['--', input.prompt] : [input.prompt]) : []),
  ]

  return {
    id: DEFAULT_PROGRAM,
    start: (input) => argv(input),
    members: true,
    resume: ({ tier, effort, prompt, session, earlier }) => {
      // What the session ran on: a finished terminal's own arguments, so a changed role table never switches a resumed lead.
      const ranOn = earlier
        .map((args) => ({ tier: flagOf(args, '--model'), effort: flagOf(args, '--effort') }))
        .find((r) => r.tier)
      return argv({ tier: ranOn?.tier ?? tier, effort: ranOn?.effort ?? effort, prompt, session })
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
      })
    },

    async prepare({ cwd, account, timeoutMs }) {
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
        result = await runProcess(withStderr([options.pretrustBin, cwd]), timeoutMs, { group: true })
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
