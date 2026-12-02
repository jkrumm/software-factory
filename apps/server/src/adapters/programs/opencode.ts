import { ok } from '../../kernel/result.ts'
import type { LeadProgram } from '../../domains/leads/ports.ts'

export const OPENCODE_PROGRAM = 'opencode'

export interface OpenCodeOptions {
  /** the launcher that starts OpenCode as a factory lead (dotfiles `scripts/oc-lead`); `FACTORY_OPENCODE_BIN` */
  bin: string
  /** the plugin directory that reports the lead's turns (`integrations/opencode/factory-lead` of the release) */
  pluginDir: string
}

/** OpenCode's session id rule, which the launcher checks too: it starts with `ses` and holds letters, digits, `_`, `.` and `-`. */
const SESSION_ID = /^ses[A-Za-z0-9_.-]*$/

/** The session id of a spawn key: the same key always names the same session, so a restart finds its history. */
export const sessionIdOf = (key: string): string => `ses_${key.replace(/[^A-Za-z0-9_.-]/g, '-')}`

/** The value after `--flag` in a program's arguments. */
const flagOf = (argv: readonly string[], flag: string): string | undefined => {
  const at = argv.indexOf(flag)
  return at >= 0 ? argv[at + 1] : undefined
}

/**
 * What the brief of an OpenCode lead says about the orders above it: the program has no subagents and no slash commands, so
 * the review of order 6 is the lead's own read of a prepared job. A tier or model id is never named here: the launcher maps
 * the tier word.
 */
function briefOf({ issue, worktree }: { issue: number; worktree: string }): string {
  return `## Your program

You run on OpenCode, not Claude Code. The orders above hold, with these differences:

- There are no subagents and no slash commands: \`@implementer\`, \`Explore\` and \`/review\` do not exist. Write every change yourself, and search with \`rg\` and \`ls\` in the shell.
- Order 6, your own review of a ship range: run \`agw review prepare --cwd ${worktree} --scope <merge-base>..HEAD --thread factory-${issue} --context '<what the Issue asked and what it must not touch>' --commit --format json\` (a thread of \`-ship2\` after a land, \`-redesign\` at \`needs-human\`). At status \`ready\` read the file \`promptFile\` names and do the review exactly as it says, reading the whole diff in the job directory, as a read that is separate from your writing. Submit your JSON reply verbatim: \`agw review submit <jobId> --attempt 1 --commit --format json\` with the reply on stdin, then answer every finding with \`agw review dispose\`. \`factory land\` reads \`agw review covered\` for the range. \`held\` is a wait, as in order 6.
- A note from the factory or the owner arrives as new input in your session, also while a turn runs. The factory reads your turns from a plugin: a turn that ends with nothing reported is sent back to you once, as input.`
}

/**
 * OpenCode on an open model as a lead's program, started through one launcher: `<launcher> --tier <tier> --effort <effort>
 * --session <id> <prompt>`. The launcher maps the tier word to the model, reads the gateway token and loads the plugins of
 * `OC_LEAD_PLUGINS`; this profile holds no model id and no credential. There is no account: the lead runs on the gateway,
 * whatever account the capacity pass booked it on.
 */
export function openCode(options: OpenCodeOptions): LeadProgram {
  const { bin } = options

  const argv = (input: { tier: string; effort: string; session: string; prompt: string }): string[] => [
    bin,
    '--tier',
    input.tier,
    '--effort',
    input.effort,
    '--session',
    input.session,
    input.prompt,
  ]

  return {
    id: OPENCODE_PROGRAM,
    start: ({ key, tier, effort, prompt }) => argv({ tier, effort, session: sessionIdOf(key), prompt }),
    resume: ({ key, tier, effort, prompt, session, earlier }) => {
      // What the session ran on: a finished terminal's own arguments, so a changed role table never switches a resumed lead.
      const ranOn = earlier
        .map((args) => ({ tier: flagOf(args, '--tier'), effort: flagOf(args, '--effort') }))
        .find((r) => r.tier)
      return argv({
        tier: ranOn?.tier ?? tier,
        effort: ranOn?.effort ?? effort,
        // the id the plugin reported is the one the start chose; a value that is no OpenCode id is not trusted
        session: SESSION_ID.test(session) ? session : sessionIdOf(key),
        prompt,
      })
    },

    // No account: nothing of Claude Code's (`CLAUDE_CONFIG_DIR`) and no registry to refuse an account by.
    environment: async () => ok({ OC_LEAD_PLUGINS: options.pluginDir }),
    prepare: async () => ok(undefined),

    runs: (args) => args[0] === bin,
    // OpenCode's turns are told by its plugin, not read off its screen: a drawn screen is a program that takes text (a note sent
    // into a working turn steers it), and one that has no way to show a draft in its box.
    atPrompt: (screen, options) => options?.pressOnly !== true && screen.trim() !== '',
    // A turn that failed was reported by the plugin as an API error: the screen says only that the program is up.
    apiErrorPrompt: (screen) => (screen.trim() === '' ? 'none' : 'empty'),
    submitKeys: ['enter'],
    startAnswer: () => null,
    brief: briefOf,
    // The plugin has no `limit_stop` (a gateway wall is no Claude Code account's) and no notification hook.
    events: ['session_started', 'turn_started', 'turn_ended', 'api_error', 'session_ended'],
    // OpenCode keeps its history in its own database, which the factory reads no transcript from.
    transcriptDirs: async () => [],
  }
}
