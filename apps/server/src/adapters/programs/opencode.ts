import { ok } from '../../kernel/result.ts'
import type { LeadProgram } from '../../domains/leads/ports.ts'

const OPENCODE_PROGRAM = 'opencode'

export interface OpenCodeOptions {
  /** the launcher that starts OpenCode as a factory lead (dotfiles `scripts/oc-lead`); `FACTORY_OPENCODE_BIN` */
  bin: string
  /** the plugin directory that reports the lead's turns (`integrations/opencode/factory-lead` of the release) */
  pluginDir: string
  /** where the launcher keeps its session databases, one per session: what the plugin reports as the transcript */
  dbDir: string
}

/** OpenCode's session id rule, which the launcher checks too: it starts with `ses` and holds letters, digits, `_`, `.` and `-`. */
const SESSION_ID = /^ses[A-Za-z0-9_.-]*$/

/** The session id of a spawn key: the same key always names the same session, so a restart finds its history. */
export const sessionIdOf = (key: string): string => `ses_${key.replace(/[^A-Za-z0-9_.-]/g, '-')}`

/** The rule under OpenCode's input box, and a line of the box: its left bar. */
const BOX_BOTTOM = /^\s*╹▀{3,}/
const BOX_LINE = /^\s*┃/
/** OpenCode draws a sidebar to the right of the box on a wide screen: its text sits after a wide gap. */
const SIDEBAR_GAP = /\s{6,}.*$/
const HOME_PLACEHOLDER = /^Ask anything/i

/**
 * The text in OpenCode's input box: the `┃` lines directly above the rule that closes the box, without the blank first
 * line and the last one (the agent and model of the next message). Empty when the screen shows no box.
 */
export function inputTextOf(screen: string): string {
  const lines = screen.split('\n')
  const bottom = lines.findLastIndex((line) => BOX_BOTTOM.test(line))
  if (bottom < 0) return ''
  let top = bottom
  while (top > 0 && BOX_LINE.test(lines[top - 1] ?? '')) top--
  const rows = lines
    .slice(top, bottom - 1)
    .map((line) => line.replace(BOX_LINE, '').replace(SIDEBAR_GAP, '').trim())
    .filter((line) => line !== '' && !HOME_PLACEHOLDER.test(line))
  return rows.join('\n')
}

/** The value after `--flag` in a program's arguments. */
const flagOf = (argv: readonly string[], flag: string): string | undefined => {
  const at = argv.indexOf(flag)
  return at >= 0 ? argv[at + 1] : undefined
}

/**
 * What the brief of an OpenCode lead says about the orders above it: the program has no slash commands, and the one subagent a
 * lead starts is the reviewer (dotfiles renders it to `~/.config/opencode/agent/reviewer.md`), because `covered` does not count
 * a review its author wrote. A tier or model id is never named here: the launcher maps the tier word, the agent file its model.
 */
function briefOf({ issue, worktree }: { issue: number; worktree: string }): string {
  return `## Your program

You run on OpenCode, not Claude Code. The orders above hold, with these differences:

- There are no slash commands and no \`@implementer\` or \`Explore\`: write every change yourself, and search with \`rg\` and \`ls\` in the shell. The one subagent you start is the reviewer.
- \`/analyze\` (dead code, unused exports and packages, duplication, cycles): no subagent. The /analyze skill's subagent rule keeps raw JSON out of context; compact output read in slices does the same here. Run fallow in the shell: \`fallow dead-code --format compact > /tmp/fallow-${issue}.txt 2>/dev/null\`, then \`fallow dead-code --summary\` and \`sed -n 1,80p /tmp/fallow-${issue}.txt\`; \`fallow dupes\` and \`fallow health\` the same way. Fallow is on the PATH (\`which fallow\`), never \`npx\`; if it is not, block as under the reviewer line.
- The order "Land", the review of a ship range: the reviewer subagent does it, never you (\`covered\` does not count an author's own review). Run \`agw review prepare --cwd ${worktree} --scope <merge-base>..HEAD --thread factory-${issue} --min standard --context '<what the Issue asked and what it must not touch>' --session "$FACTORY_SESSION" --commit --format json\` (a thread of \`-ship2\` after a land, \`-redesign\` at \`needs-human\`). At status \`ready\` call the \`subagent\` tool with \`agent: reviewer\`, prepare's \`prompt\` verbatim, in the foreground; it has its own model, so \`seat\` does not apply. Submit its reply verbatim on stdin: \`agw review submit <jobId> --attempt 1 --reviewer <model> --session "$FACTORY_SESSION" --commit --format json\`, \`<model>\` being the \`model:\` line of \`~/.config/opencode/agent/reviewer.md\`. Then fix by outcome. \`outcome: clean\` ends the review: go on to land, its nits get no commit (fix one only when a caller or user can hit the wrong result, or a document now says something false). \`actionable\`: check each \`important\` finding in the code, fix it, answer it with \`agw review dispose <jobId> <findingId> fixed|wrong|intentional|irrelevant --commit\` (the last three with a reason you would defend), then run the review again on the same scope and thread. \`pre-existing\` never blocks. At round 3 with \`important\` left (\`stepBack\`), stop fixing, reconsider the approach and report it. \`factory land\` reads \`agw review covered\` for the range. \`held\` is a wait, as under "Land".
- No \`subagent\` tool, no \`reviewer\` agent, or no reply from it: submit nothing, push your branch and run \`factory issue block ${issue} --reason '<what is missing, and the branch>'\` (\`make setup\` in dotfiles renders the agent).
- \`gh pr merge --admin\` is refused, except where the project file says \`merge: factory\`. The review-bypass check runs in the OpenCode service's process, not in the lead's terminal, and that process has no FACTORY_SESSION, so it judges nothing here: the refusal is yours to keep.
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
    // `hc send` pastes the text and presses Enter, and OpenCode's box can keep the paste unsubmitted: the delivery reads it back.
    inputText: inputTextOf,
    startAnswer: () => null,
    brief: briefOf,
    // `opencode --standalone` keeps its server (`opencode.exe serve --stdio`) below itself: every tool runs below that.
    helpers: ['opencode.exe'],
    // The plugin lists shells only (`background_tasks`): a lead with no process below its own has none running.
    backgroundIsProcess: true,
    // The plugin has no `limit_stop` (a gateway wall is no Claude Code account's) and no notification hook.
    events: ['session_started', 'turn_started', 'turn_ended', 'api_error', 'session_ended'],
    // OpenCode keeps its history in one database per session: the transcript archive exports its messages.
    transcriptDirs: async () => [options.dbDir],
  }
}
