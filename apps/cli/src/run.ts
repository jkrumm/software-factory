import { realpathSync } from 'node:fs'
import { type ParseArgsOptionsConfig, parseArgs } from 'node:util'
import {
  CALLER_CLASSES,
  type CallerClass,
  callersOfVerb,
  entryOf,
  listedVerbs,
  type RoleEntry,
  THREAD_PROBES,
  VERB_CALLERS,
  VERB_DOCS,
  verbIndex,
} from '@software-factory/contract'
import pkg from '../package.json' with { type: 'json' }
import { bodyJsonSchema } from './body-schema.ts'
import { deployLockVerb, lockArgs } from './deploy-lock.ts'
import { remoteDeployVerb, remoteLandVerb, remoteLeadIn } from './lead-remote.ts'
import { landVerb } from './land.ts'
import { markDoctorVerb } from './mark-doctor.ts'
import { threadDoctorVerb } from './thread-doctor.ts'
import { isThreadVerb, showsThing, showThing, threadVerb } from './thread.ts'
import { doorTokenVerb } from './door.ts'
import { EXIT, FactoryError, type Notice, noticeLine, usage } from './exit.ts'
import { correctFlags, positionalAsFlag } from './corrections.ts'
import { commandLine, nearest } from './fix.ts'
import { filingContract, filingGuide } from './filing.ts'
import { asksForJson, HeldLines, sayInPassing, sayNotice } from './held.ts'
import { exampleLine, fullHelp, shortHelp, usageOf } from './help.ts'
import { followVerb } from './follow.ts'
import { OPERATIONS } from './generated/operations.ts'
import { aboutVerb } from './about.ts'
import { artifactCheckVerb } from './artifact-check.ts'
import { awayCheckVerb } from './away-check.ts'
import { planVerb } from './plan.ts'
import { projectVerb } from './project.ts'
import { mergeBlocksVerb } from './merge-blocks.ts'
import { RELEASE_BIN } from './release-bin.ts'
import { planMergeVerb } from './plan-merge.ts'
import { planSplitVerb } from './plan-split.ts'
import { planTidyVerb } from './plan-tidy.ts'
import { checkRoomVerb } from './check-room.ts'
import { relayVerb } from './relay.ts'
import { queueNextVerb } from './queue-next.ts'
import { queueLendVerb, queuePlacesVerb } from './queue-places.ts'
import { retroVerb } from './retro.ts'
import { extensionOf, type FlagValue, type Io, type Operation, runOperation } from './operation.ts'
import { issueShowVerb } from './issue-show.ts'
import { type Format, render } from './output.ts'
import { retiredHint } from './retired.ts'
import { DEFAULT_ROLES_FILE, loadRoleTable } from './roles.ts'
import { slotVerb } from './slot.ts'

const BIN = 'factory'

/**
 * Words that stand for a generated command: `factory health` is `health get`. Checked only when no command has the words.
 * Each use answers as the target does and prints one `alias` notice naming the new words; `since` is the date the alias
 * began, so that one at zero calls for 30 days (the retro table) can be removed on evidence.
 */
interface Alias {
  from: string
  to: string
  since: string
  /** the arguments both forms take, for the help */
  args?: string
}

const ALIASES: readonly Alias[] = [
  { from: 'health', to: 'health get', since: '2026-11-08' },
  // The old read verbs.
  { from: 'read issue', to: 'issue show', since: '2026-11-08', args: '<id>' },
  { from: 'read issues', to: 'issue list', since: '2026-11-08' },
  { from: 'read loops', to: 'loop list', since: '2026-12-06' },
]

/** `<noun> get` for every noun that has `show` and no `get`: callers guess the one the other nouns have. */
const showAliases = (operations: readonly Operation[]): Alias[] =>
  operations
    .filter(
      (op) =>
        op.command[1] === 'show' && !operations.some((o) => o.command[0] === op.command[0] && o.command[1] === 'get'),
    )
    .map((op) => ({
      from: `${op.command[0]} get`,
      to: `${op.command[0]} show`,
      since: '2026-12-06',
      args: op.pathParams.map((name) => `<${name}>`).join(' '),
    }))

const aliasesOf = (operations: readonly Operation[]): Alias[] => [...ALIASES, ...showAliases(operations)]

const aliasHelp = (operations: readonly Operation[]): string[] =>
  aliasesOf(operations).map(({ from, to, since, args }) => {
    const call = (words: string) => (args ? `${words} ${args}` : words)
    return `  ${call(from).padEnd(24)}${call(to)} (since ${since})`
  })

const firstSentence = (text: string): string => text.split(/\.(?:\s|$)/)[0] ?? text

export const HAND_WRITTEN: readonly [string, string][] = [
  ['version', "the CLI's version and, in a deployed release, its commit"],
  ['role list', 'the role table: role, tier, effort (the tracked file, no server)'],
  ['role get <role>', 'one role: {"role", "tier", "effort"}; unknown is exit 4'],
  [
    'slot run [--quick | --off-mini [--relayed]] [--mac] [--again] [--confirm] [--name <label>] -- <cmd>',
    "run <cmd> in one of the host's test slots; a call already green, or red in tests, on the same tree answers at once, --again runs it; a red off the mini is run again on it unless that step's reds there have proven true, --confirm runs it anyway (exit 75: no slot in time; a server that is down is waited for, then a host-local slot); --quick: a run of a few test files skips that line in a one-place lane and is stopped after 2 min (exit 124); --mac: the command needs macOS, so it stays on the mini and counts as no step a repo could move off it, without taking the apple class. The failed tests of a repo's red runs: factory read test-failures --repo <name>. A test, build or pack run is a step too: slot it under its own step, as --name '<project> test' -- bun test, so its size and its record off the mini are its own. Lint, format and type checks are not slotted by hand: a repo's fast check runs them where it has them. Run a make target that takes its own slots directly, without wrapping it",
  ],
  [
    'slot home [--off --until <time> | --on] [--format json|plain]',
    'keeps test steps off the mini until <time> (2027-01-03T18:00:00Z), ended early by --on: a step of an own project waits for a step host and its red stands without a run on the mini (bar a fault of the host and a red only the mini can judge); bare, lists what still runs here, each with its reason',
  ],
  [
    'deploy-lock --project <name> -- <cmd>',
    'run <cmd> holding the host-local deploy lock of <name> (waits for a live holder; exit 75: no lock in time or unreadable, closed)',
  ],
  [
    'merge-lock --project <name> -- <cmd>',
    "run <cmd> holding the host-local merge lock of <name>, the one rebase-push-CI-merge window of a repo (waits up to 90 min for a live holder; exit 75: no lock in time or unreadable, closed). Others merge until the window is got (stderr says when), so <cmd> reads the branch's head itself, never from before the call",
  ],
  [
    'land [--pr <n>] [--base <branch>] [--method squash|rebase|merge] [--allow-red] [--no-ci] [--partial <line>] [--project <name>] [--log <file>]',
    "land the worktree's branch: rebase, review check, push, the pull request (opened when missing), CI and the repo's merge guard before the merge window, then inside it a rebase, one confirming CI read, the guard (a disjoint rebase the repo's `make merge-disjoint` clears takes neither), the merge and the landed commits; a lead above the light row stops once before the window and a light session lands; --partial \"<acceptance line not met yet>\" keeps the plan row open and hands nothing over; a range of plan files and Markdown docs only (no agent instruction) skips the pull request and CI where the factory merges: `factory plan check`, `make docs-check`, `make public-scan` and the repo's format check run, then it pushes to the default branch inside the merge window; a refusal names the step and the next command, a rerun resumes (exit 1: refused, 75: no window in time)",
  ],
  [
    'follow [--issue <id>] [--since <cursor>] [--until-closed]',
    'the change stream, one line per change; Ctrl-C exits 0; --until-closed ends when --issue closes',
  ],
  [
    'retro [--days <n>] [--digests <dir>] [--no-transcripts]',
    "the weekly retro's bundle as JSON: GET /v1/retro plus a pass over the lead transcripts (no model)",
  ],
  [
    'door token new <source> [--rotate]',
    "a fresh token for a source in the door's tokens file, printed once (offline)",
  ],
  [
    'lead check-room --host <name>',
    'run every probe of config/lead-parity.json in a container started as a lead’s on the host, one line each (exit 1: a red one); the result is stored for the host and kit, and a host whose newest kit is red or unchecked gets no new lead; minutes',
  ],
  ['issue schema', 'the Issue-filing contract: facts keys, example, flags, which path to use (offline)'],
  [
    'artifact check <file> [--format json|plain]',
    "check a view spec (the JSON of an artifact of the format view; - is stdin) offline: its shape, every read against the list of reads, every path against that read's answer, every template against its bindings; each problem with its path, the nearest read for one not on the list; exit 2 on a problem",
  ],
  ['plan schema', "the plan file's format page, docs/plan.md (offline)"],
  [
    'plan new <project>/<plan> --name <words> --outcome <sentence> [--about <project> ...] [--later ...] [--template <name> --var k=v ...]',
    'write docs/plan/<plan>/plan.md in this checkout (a new one needs --name and --outcome, one that is there takes none of the three) and, with a template (read, library-release, expand-contract, cutover), its row files, stamped <name>@<sha7>; --var repeats for a list; a taken key gets a -2 suffix and says so; --later files none of its rows until plan promote (--window YYYY-MM[..YYYY-MM], --when <words>, --after <project>/<plan>); run `factory plan check` after (offline)',
  ],
  [
    'plan put <project>/<plan> <key> --row @file|- | --folder <dir> [--drop <key> ...] [--dry-run] [--format json|plain]',
    'land one row (<key> --row) or a whole plan (--folder: its plan.md and row files; --drop removes rows) in one commit from a temporary worktree of the default branch, then sync; --folder also files the rows and says rows, Issues, seats and cost. A key in done/ (--folder skips it), a row whose Issue a lead has started (--folder lands it and says what no longer applies) and a repo a person merges are refused; --dry-run writes nothing',
  ],
  [
    'plan promote <project>/<plan>',
    'end a later plan in this checkout: remove the later block from its plan.md, after the folder check passes on the result (else nothing is written), and print the commit, push and sync commands (offline)',
  ],
  [
    'plan shelve <project>/<plan> [--window <months>] [--when <words>] [--after <project>/<plan> ...]',
    'make a plan later in this checkout: write the later block into its plan.md, replacing one (--window YYYY-MM[..YYYY-MM]; no flags: `later: {}`), after the folder check passes on the result (else nothing is written), and print the commit, push and sync commands (offline)',
  ],
  [
    'plan check [path]',
    'check a plan file or folder (docs/plan, one plan docs/plan/<plan>; default docs/plan when it exists, else docs/plan.yaml; - is stdin) with line numbers; exit 2 on a problem (offline); a fragment file takes --home <plan.yaml> for the keys of the plan it joins',
  ],
  [
    'plan graph [path] [--format svg|json] [--live [--critical]]',
    "draw a plan file or folder (default docs/plan when it exists, else docs/plan.yaml; - is stdin) as an SVG: a lane per repo, a card per row by starting seat, each edge kind its own line, a glyph per gate, the longest chain heavy (offline); --home <plan.yaml> resolves a fragment's after keys; <project>/<plan> --live draws the plan as the server holds it (closed cards filled, broken edges cracked, held and stranded named; --critical marks the longest remaining chain)",
  ],
  [
    'plan split [docs/plan.yaml] [--plan <name> | --by-prefix] [--out docs/plan] [--verify]',
    'turn a plan file into a plan folder: one file per row, a stub row under done/ with its Issue, an edge to it as that Issue; --plan puts every row in one plan, else one plan per key prefix; the file is left with rows: []; --verify prints how many rows were compared and checks the folder (offline)',
  ],
  [
    'plan tidy [project]',
    "move every row file of this checkout's plan folder whose Issue is closed to its plan's done/, with issue, outcome and closed, staged by git mv; no commit and no edge rewritten: commit it as a plan-only change; a rerun moves nothing",
  ],
  ['project schema', "the project file's author page, docs/project.md, with the generated key reference (offline)"],
  [
    'project check [file] [--repo <dir>]',
    'check a project.yaml (default project.yaml, - is stdin) with line numbers; --repo judges a host-local file against that checkout; warns on retired keys, missing make targets, a name that is not the repo and a comment citing a missing document; exit 2 on a problem (offline)',
  ],
  [
    'about list [--figures] [--all] [--format json|plain]',
    "the about record of each shown project under the repo roots as one typed list: id, title, line, text, state, group, parent, site, docs, packages, topics, uses, usedBy, facts, figures, repo address (null when private), licence, newest release; product before stack, then by title; --figures reads each figure's number from its url and, where .changes/ names no release, the latest version of the first npm package (10 s each, one retry; a failure is null with its reason in `why`, or `releaseWhy` for a release: plain output says the reason on stderr, --format json carries it in the answer and leaves stderr empty); plain is one tab-separated line an entry, cut at 8 KB unless --all; exit 2 on an about record that does not parse or a parent or use that is no shown project (offline)",
  ],
  [
    'about render [--write] [--format json|plain]',
    'in this checkout, the README block between the about:start and about:end lines (heading, line, badges, links, Built with) and the description, homepage and keywords of each npm package file, written from the about record in project.yaml; without --write it changes nothing, prints each difference and exits 1 (0: equal); --write puts the block on top of README.md when it has no markers; exit 2 on an unreadable record, a lone marker or an npm package no file or two files of one depth carry the name of (offline)',
  ],
  ['about schema', 'the JSON Schema of the list `about list --format json` prints (schema/about.schema.json, offline)'],
  [
    'plan merge <base> <ours> <theirs>',
    "a git merge driver for docs/plan.yaml: keeps master's file and appends the branch's added rows (offline)",
  ],
  [
    'plan merge-blocks <base> <ours> <theirs> <marker-size>',
    'a git merge driver for a file marked merge=generated-blocks: merges what a person wrote and keeps the current side of each generated block (offline)',
  ],
  [
    'away check <logins|signed|gates|drains|supply|switch|drill|all> [--leave <date>] [--until <date>]',
    'the seven departure lines as read-only checks, one line each: "<line>: needed|done, why, run: the command"; exit 0 while needed, 1 when done (the errand --check convention), 2 when a read fails; the dates are the flags, else the away record unless that absence has ended, else now and 14 days after it',
  ],
  [
    'mark doctor [--repo <name>] [--format json|plain]',
    'walk the marks path over HTTP with a probe mark, one line per step: session, annotation, submit, no-issue, reply, event, answers, holder (a live hold\'s terminal would hear a note); "<step>: ok <detail>", "<step>: FAIL <why>" or skipped; exit 0 when all eight are ok, 1 when one failed; --repo defaults to software-factory; run it on the factory\'s host',
  ],
  [
    'thread doctor <product> [--case <n> | --all] [--keep] [--format json|plain]',
    `ask the agent of a probe chat fixed questions and time each answer: --all runs cases 1 to 12 (two cold starts, eight status questions, one during a turn, one after its terminal was killed), --case one of 1 to ${THREAD_PROBES.length} (a warm case asks case 2 first); per message the load, the seconds from stored to taken, to the first word in the record and to answered, the answers stored and the tokens its take printed; exit 1 when a message was not sent, not answered exactly once or out of order; the chats are ended after the run unless --keep; it starts real sessions, so by hand only, on the host of the factory, never in make verify`,
  ],
  [
    'queue next [<issue> --why <words> | --undo <issue>] [--format json|plain]',
    'put a queued Issue, and what must close before it, ahead of every plan rank (after incidents and landings; a full repo, a date, a gate or the host still hold it); it ends when the Issue starts, closes or is held by a pause, and counts again after a lead moves up a seat or off its machine or account; --undo takes it back; no argument lists the entries, oldest first',
  ],
  [
    'queue places <n> --project <name> --until <time> [--why <words>] | --clear --project <name>',
    "a product's places until a time (at most 14 days), in place of its leads and places count, up or down; it lifts no lane, date or host rule; --clear takes it back",
  ],
  [
    'queue lend <on|off> [--project <name>] [--why <words>]',
    'off by default: on, an Issue its leads alone hold takes a place beyond them while no other project has something to start and the host has room; one a look, two a project; never for leads: 1',
  ],
  [
    'relay agw -- <agw arguments>',
    "a lead on another machine runs agw on the mini: review (of pushed commits: --scope <base>..HEAD or --branch), web, research, prose-gate, hdx reads and otel. The job of a prepare is unpacked here. An argument starting with @, --input and every other agw verb are refused. Other programs go the same way, `factory relay <program> -- <arguments>`, by an allow list: gh reads and edits of its own pull request, rollhook's read verbs, make verify in the twin",
  ],
  ['hook <event>', 'the Claude Code hook (reads FACTORY_SESSION; never fails the session)'],
]

const asksHelp = (argv: readonly string[]): boolean => argv.includes('--help') || argv.includes('-h')

/**
 * The help of a hand-written verb (`factory plan check --help`), or of a noun that has only such verbs
 * (`factory slot --help`); null when argv asks for no help or names neither. `--full` adds nothing here, except for
 * `issue schema`, whose whole text is the filing contract.
 */
function handWrittenHelp(argv: readonly string[], operations: readonly Operation[]): string | null {
  const end = argv.indexOf('--')
  const own = end === -1 ? argv : argv.slice(0, end)
  if (!asksHelp(own)) return null
  const row = HAND_WRITTEN.find(([usage]) => {
    const words = commandOf(usage).split(' ')
    return words.every((word, i) => own[i] === word)
  })
  if (!row) return handWrittenGroupHelp(own, operations)
  const [usage, summary] = row
  const command = commandOf(usage)
  if (command === 'issue schema' && own.includes('--full')) return `${filingGuide()}\n`
  return `usage: ${BIN} ${usage}\n${exampleLine(command)}\n\n${summary}\n`
}

function handWrittenGroupHelp(own: readonly string[], operations: readonly Operation[]): string | null {
  const [noun = '', ...rest] = own.filter((word) => !['--help', '-h', '--full', '--all'].includes(word))
  if (rest.length || operations.some((op) => op.command[0] === noun)) return null
  const entries = handWrittenEntries().filter((entry) => entry.group === noun)
  const help = groupHelp(noun, entries)
  return help && `${help}${entries.map((entry) => exampleLine(commandOf(entry.usage))).join('\n')}\n`
}

/** One verb as the help lists it: `group` is the noun, `token` what follows it in the list (`close <id>`), `usage` the whole line. */
interface Entry {
  group: string
  token: string
  usage: string
  summary: string
}

/** The hand-written verbs as list entries: the words after the noun up to its first flag or option are its token. */
const handWrittenEntries = (): Entry[] =>
  HAND_WRITTEN.map(([usage, summary]) => {
    const [group = '', ...rest] = usage.split(' ')
    const stop = rest.findIndex((word) => word.startsWith('[') || word.startsWith('--'))
    return { group, token: (stop === -1 ? rest : rest.slice(0, stop)).join(' '), usage, summary }
  })

const generatedEntries = (operations: readonly Operation[]): Entry[] =>
  operations.map((op) => ({
    group: op.command[0],
    token: usageOf(op).slice(op.command[0].length + 1),
    usage: usageOf(op),
    summary: firstSentence(op.summary),
  }))

/** Every verb of the CLI, hand-written and generated: what the guide's command reference is written from. */
export const commandList = (): { group: string; usage: string; summary: string }[] => entriesOf(OPERATIONS)

/** The verbs a help lists: every verb, or every hand-written one and the generated ones `caller` may call. */
function entriesOf(operations: readonly Operation[], caller?: CallerClass): Entry[] {
  const own = caller ? operations.filter((op) => op.callers?.includes(caller)) : operations
  return [...handWrittenEntries(), ...generatedEntries(own)]
}

/** The words of a usage line that name the verb: those before its first flag or placeholder. */
const commandOf = (usage: string): string => {
  const words = usage.split(' ')
  const stop = words.findIndex((word) => /^[<[-]/.test(word))
  return (stop === -1 ? words : words.slice(0, stop)).join(' ')
}

/**
 * `factory schema --index`: one JSON line per verb, offline. A verb with no entry in the verb table has its summary, an
 * empty example and task, and the callers its policy row gives (none for a hand-written one).
 */
function schemaIndex(operations: readonly Operation[]): string {
  const docs = new Map(VERB_DOCS.map((doc) => [doc.command, doc]))
  const generated = new Map(operations.map((op) => [op.command.join(' '), op.callers ?? []]))
  return entriesOf(operations)
    .map(({ usage, summary }) => {
      const command = commandOf(usage)
      const doc = docs.get(command)
      return `${JSON.stringify({
        command,
        summary: doc?.line ?? summary,
        usage: `${BIN} ${usage}`,
        example: doc?.example ?? '',
        task: doc?.task ?? '',
        callers: doc ? callersOfVerb(doc, VERB_CALLERS) : (generated.get(command) ?? []),
      })}\n`
    })
    .join('')
}

/** `text` wrapped at `width` columns on its `, ` joints, continuation lines indented by `indent`. */
function wrapList(items: readonly string[], first: string, indent: number, width = 100): string[] {
  const lines: string[] = []
  let line = first
  items.forEach((item, i) => {
    const piece = i < items.length - 1 ? `${item}, ` : item
    if (line.trim() !== '' && line.length + piece.trimEnd().length > width) {
      lines.push(line.trimEnd())
      line = ' '.repeat(indent)
    }
    line += piece
  })
  lines.push(line.trimEnd())
  return lines
}

/** The verb list: one row per noun, its verbs after it; the words that stand alone (`version`, `follow`) share the last row. */
function verbList(entries: readonly Entry[]): string[] {
  const groups = new Map<string, string[]>()
  for (const entry of entries) groups.set(entry.group, [...(groups.get(entry.group) ?? []), entry.token])
  const alone = [...groups].filter(([, tokens]) => tokens.every((token) => token === '')).map(([group]) => group)
  const nouns = [...groups].filter(([group]) => !alone.includes(group)).sort(([a], [b]) => a.localeCompare(b))
  const width = Math.max(...nouns.map(([group]) => group.length), 'also'.length) + 2
  return [
    ...nouns.flatMap(([group, tokens]) =>
      wrapList(
        tokens.filter((token) => token !== '').sort((a, b) => a.localeCompare(b)),
        `  ${group.padEnd(width)}`,
        2 + width,
      ),
    ),
    ...(alone.length ? wrapList(alone.sort(), `  ${'also'.padEnd(width)}`, 2 + width) : []),
  ]
}

/** What a whole group needs beyond its verbs: a group's every verb is refused the same way, so the help says it once. */
const GROUP_NOTES: Readonly<Record<string, string>> = {
  read: 'every read verb is a GET and needs a bearer token: FACTORY_READ_TOKEN (reads only) or FACTORY_TOKEN; with neither the server answers 401 (exit 3), except on a host with a deployed release and secrets-run, where a token is resolved from it (the owner token; in a session the factory started, the agent token)',
}

/** `factory issue --help`: the verbs of one noun with their usage and summary; null when no verb has that noun. */
function groupHelp(group: string, entries: readonly Entry[]): string | null {
  const own = entries.filter((entry) => entry.group === group).sort((a, b) => a.usage.localeCompare(b.usage))
  if (!own.length) return null
  const width = Math.max(...own.map((entry) => entry.usage.length)) + 2
  const note = GROUP_NOTES[group]
  // The verb table's line is written to be read whole; a summary is cut to its first clause.
  const lines = new Map(VERB_DOCS.map((doc) => [doc.command, doc.line]))
  return [
    `usage: ${BIN} ${group} <verb> [flags]`,
    ...(note ? ['', note] : []),
    '',
    ...own.map((e) => `  ${e.usage.padEnd(width)}${lines.get(commandOf(e.usage)) ?? clauseOf(e.summary)}`),
    '',
    `${BIN} ${group} <verb> --help: one verb in full`,
    '',
  ].join('\n')
}

/** A group lists each verb's first clause: the summary up to the first ": ", "; " or ". " outside parentheses. */
const CLAUSE_ENDS = [': ', '; ', '. ']
const CLAUSE_MAX = 80
const ELLIPSIS = '...'

function clauseEnd(summary: string): number {
  let depth = 0
  for (let i = 0; i < summary.length; i++) {
    const char = summary[i]
    if (char === '(') depth++
    else if (char === ')') depth--
    else if (depth === 0 && CLAUSE_ENDS.some((end) => summary.startsWith(end, i))) return i
  }
  return summary.length
}

/** The first clause of a summary, at most CLAUSE_MAX characters, ending in "..." when anything was cut. */
function clauseOf(summary: string): string {
  const head = summary.slice(0, clauseEnd(summary))
  if (head.length === summary.length && head.length <= CLAUSE_MAX) return head
  if (head.length <= CLAUSE_MAX - ELLIPSIS.length) return `${head}${ELLIPSIS}`
  const fit = head.slice(0, CLAUSE_MAX - ELLIPSIS.length)
  const at = fit.lastIndexOf(' ')
  return `${(at > 0 ? fit.slice(0, at) : fit).trimEnd()}${ELLIPSIS}`
}

function realPath(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** The commit of the release a deployed executable runs; undefined anywhere else. */
function releaseOf(execPath: string): string | undefined {
  return RELEASE_BIN.exec(realPath(execPath))?.[1]
}

/**
 * Whose index the help prints, from the environment alone, so it works with the server down: the agent of a product's
 * chat (FACTORY_THREAD) is `thread`, a team member (FACTORY_CALLER=member) is `member`, another session the factory started
 * (FACTORY_SESSION) is an agent, else FACTORY_CALLER when it names a class of the policy table, else the owner.
 */
function callerOf(env: Io['env']): CallerClass {
  if (env.FACTORY_THREAD) return 'thread'
  if (env.FACTORY_CALLER === 'member') return 'member'
  if (env.FACTORY_SESSION) return 'agent'
  return CALLER_CLASSES.find((name) => name === env.FACTORY_CALLER) ?? 'owner'
}

/** An agent's, a chat's or a member's help: the calls it may make by task, short enough to sit in a lead's context. */
const agentHelp = (lines: readonly string[]): string =>
  [
    `usage: ${BIN} [--format json|plain] <command>. Each line below is a call, "${BIN}" left out, then # what it does.`,
    '',
    ...lines,
    '',
    `${BIN} <group> <verb> --help: flags; --help --all: every verb; schema --index: JSON lines. A value '-' is stdin,`,
    "'@path' a file. Failures are one JSON line on stderr.",
    '',
  ].join('\n')

/** The help by noun: the verbs of the caller's index, or with `--all` every verb and the aliases. */
function nounHelp(operations: readonly Operation[], caller: CallerClass, all: boolean): string {
  const listed = new Set(listedVerbs({ caller, docs: VERB_DOCS, callers: VERB_CALLERS }).map((doc) => doc.command))
  const entries = entriesOf(operations)
  return [
    `usage: ${BIN} [--format json|plain] <command>`,
    '',
    all ? 'verbs:' : 'verbs (--all lists every verb):',
    ...verbList(all ? entries : entries.filter((entry) => listed.has(commandOf(entry.usage)))),
    '',
    ...(all
      ? ['aliases (each answers as its target and prints a notice naming the new words):', ...aliasHelp(operations), '']
      : []),
    `${BIN} <group> --help lists a group's verbs; ${BIN} <group> <verb> --help lists a verb's flags. A request body is one`,
    "flag per property, or --body '<json>'; a body field can be a positional argument after the ids (shown as <text>); a",
    "negative number goes after --. A string or JSON flag or argument takes '-' for all of stdin and '@path' for a file",
    "('@@x' is the text '@x'). In a lead's session (FACTORY_SESSION=lead-<issue>-<attempt>) --attempt is filled from it.",
    '',
    'environment:',
    '  FACTORY_URL         the server (default http://127.0.0.1:7793)',
    '  FACTORY_API_SOCKET  a unix socket to the server; wins over FACTORY_URL, and no token is read or sent',
    "  FACTORY_TOKEN       the bearer token (a lead's agent token, the orchestrator's); always wins",
    '  FACTORY_READ_TOKEN  used when FACTORY_TOKEN is not set; reads only',
    "                      with neither set, on the host a token is resolved from the deployed release's .env.tpl",
    "                      through secrets-run: the owner's, in a session the factory started (FACTORY_SESSION) the",
    "                      agent's, never the owner's (offline commands never resolve one)",
    "  FACTORY_CALLER      whose verbs --help lists outside a session (default owner); a team member's session sets member",
    '  FACTORY_ROOT        the deployed releases (default ~/.software-factory)',
    '  FACTORY_ROLES_FILE  the role table (default: config/roles.json of this checkout or release)',
    '',
    "Data goes to stdout, every failure to stderr as one JSON line; exit codes are agw's (0 ok, 1 general, 2 usage,",
    '3 auth, 4 not found, 5 conflict, 7 network, 8 rate limited, 9 contract mismatch).',
    '',
  ].join('\n')
}

/** `factory --help`: the index of the caller's class; a class with no entries reads the owner's. */
function help(operations: readonly Operation[], env: Io['env'], all: boolean): string {
  const named = callerOf(env)
  const index = { docs: VERB_DOCS, callers: VERB_CALLERS }
  const caller = listedVerbs({ ...index, caller: named }).length ? named : 'owner'
  return !all && (caller === 'agent' || caller === 'thread' || caller === 'member')
    ? agentHelp(verbIndex({ ...index, caller }))
    : nounHelp(operations, caller, all)
}

function formatOf(value: string | undefined): Format {
  const format = value ?? 'json'
  if (format !== 'json' && format !== 'plain') throw usage(`--format must be json or plain, got: ${format}`)
  return format
}

const roleLine = (r: RoleEntry) => [r.role, r.tier, r.effort].join('\t')

async function roleVerb(words: string[], format: Format, io: Io): Promise<void> {
  const table = await loadRoleTable(io.env.FACTORY_ROLES_FILE || DEFAULT_ROLES_FILE).catch((error: unknown) => {
    throw new FactoryError('general', error instanceof Error ? error.message : String(error))
  })
  if (words.length === 2 && words[1] === 'list') {
    const roles = [...table.values()].map(entryOf)
    return io.out(render(format, { roles }, roles.map(roleLine).join('\n')))
  }
  if (words.length === 3 && words[1] === 'get') {
    const entry = table.get(words[2] ?? '')
    if (!entry) {
      throw new FactoryError('not_found', `unknown role ${words[2]}`, {
        hint: `one of ${[...table.keys()].join(', ')}`,
      })
    }
    return io.out(render(format, entryOf(entry), roleLine(entry)))
  }
  throw usage('usage: role list | role get <role>')
}

/** The words that name a command: stage 1 only has to find them, so every flag but `--format` is left alone. */
const FIRST_STAGE = {
  format: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  all: { type: 'boolean' },
  full: { type: 'boolean' },
} as const satisfies ParseArgsOptionsConfig

/** What parseArgs knows about one operation: its query flags, its body fields, and the flags every command has. */
function optionsOf(op: Operation): ParseArgsOptionsConfig {
  return {
    format: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
    body: { type: 'string' },
    schema: { type: 'boolean' },
    all: { type: 'boolean' },
    full: { type: 'boolean' },
    // every write takes it: which sentences of the memo `FACTORY_MEMO` names are meant (`factory word show`)
    ...(op.method === 'GET' ? {} : { sentences: { type: 'string' as const } }),
    ...Object.fromEntries(op.queryParams.map((name) => [name, { type: 'string' }])),
    ...Object.fromEntries(Object.keys(extensionOf(op)?.flagAliases ?? {}).map((name) => [name, { type: 'string' }])),
    // A boolean takes `--flag`, `--flag true` and `--flag false`, which parseArgs' boolean type cannot: see `bareFlagsIn`.
    ...Object.fromEntries(
      op.bodyFields.map((field) => [field.flag, { type: 'string', ...(field.repeatable ? { multiple: true } : {}) }]),
    ),
    ...Object.fromEntries(
      (extensionOf(op)?.flags ?? []).map((flag) => [flag.name, { type: 'string', multiple: true }]),
    ),
  }
}

/**
 * Rewrites the bare flags into `--flag=value`: `--flag`, `--flag true` and `--flag false` of a boolean (body field or
 * query parameter), and `--flag` of a query enum of one value (which sends that value).
 */
function bareFlagsIn(op: Operation, argv: readonly string[]): string[] {
  const booleans = new Set([
    ...op.bodyFields.filter((field) => field.kind === 'boolean').map((field) => `--${field.flag}`),
    ...op.queryFlags.filter((flag) => flag.boolean).map((flag) => `--${flag.name}`),
  ])
  const switches = new Map(op.queryFlags.filter((flag) => !flag.boolean).map((flag) => [`--${flag.name}`, flag.value]))
  const out: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i] ?? ''
    if (word === '--') {
      out.push(...argv.slice(i))
      break
    }
    const sends = switches.get(word)
    if (sends !== undefined) {
      out.push(`${word}=${sends}`)
      continue
    }
    if (!booleans.has(word)) {
      out.push(word)
      continue
    }
    const next = argv[i + 1]
    if (next === 'true' || next === 'false') {
      out.push(`${word}=${next}`)
      i++
    } else {
      out.push(`${word}=true`)
    }
  }
  return out
}

/**
 * Rewrites `--flag -value` into `--flag=-value` for a string flag, which parseArgs refuses as ambiguous. A word that is
 * itself a flag of the verb stays one, so a forgotten value is still refused.
 */
function dashValuesIn(op: Operation, argv: readonly string[]): string[] {
  const options = optionsOf(op)
  const isFlag = (word: string) =>
    word === '--' ||
    word === '-h' ||
    (word.startsWith('--') && Object.hasOwn(options, word.slice(2).split('=')[0] ?? ''))
  const out: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i] ?? ''
    if (word === '--') {
      out.push(...argv.slice(i))
      break
    }
    const next = argv[i + 1]
    const name = word.slice(2)
    const takesText = word.startsWith('--') && Object.hasOwn(options, name) && options[name]?.type === 'string'
    if (takesText && next !== undefined && next.startsWith('-') && next !== '-' && !isFlag(next)) {
      out.push(`${word}=${next}`)
      i++
    } else {
      out.push(word)
    }
  }
  return out
}

/** Stands before a word that starts with one dash while parseArgs reads it: no argument can hold a NUL. */
const EXCLUDED = /^\0/

/**
 * A verb whose last positional takes every word left (`artifact search`) reads `-word` as a word, the one it excludes, and
 * not as short flags; `-h` stays the help.
 */
function excludedWordsIn(op: Operation, argv: readonly string[]): string[] {
  if (!extensionOf(op)?.words) return [...argv]
  const end = argv.indexOf('--')
  return argv.map((word, i) => {
    const previous = argv[i - 1] ?? ''
    const isValue = previous.startsWith('--') && !previous.includes('=')
    return (end === -1 || i < end) && /^-[^-]/.test(word) && word !== '-h' && !isValue ? `\0${word}` : word
  })
}

/** Stage 2: this operation's own flags, strictly. An unknown flag is a usage error naming the command. */
export function parseOperation(op: Operation, argv: readonly string[]) {
  try {
    const parsed = parseArgs({
      args: excludedWordsIn(op, dashValuesIn(op, bareFlagsIn(op, argv))),
      options: optionsOf(op),
      allowPositionals: true,
      strict: true,
      tokens: true,
    })
    return { ...parsed, positionals: parsed.positionals.map((word) => word.replace(EXCLUDED, '')) }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const help = commandLine(BIN, [...op.command, '--help'])
    const unknown = /^Unknown option '--([^']+)'/.exec(message)?.[1]
    const near = unknown === undefined ? undefined : nearest(unknown, Object.keys(optionsOf(op)))
    if (unknown === undefined || near === undefined) {
      const none = unknown === undefined ? '' : `no flag of ${op.command.join(' ')} is near --${unknown}; `
      throw usage(`${op.command.join(' ')}: ${message}`, `${none}${help} lists its flags`, help)
    }
    const fixed = argv.map((word) =>
      word === `--${unknown}` || word.startsWith(`--${unknown}=`) ? `--${near}${word.slice(unknown.length + 2)}` : word,
    )
    throw usage(
      `${op.command.join(' ')}: ${message}`,
      `did you mean --${near}? ${help} lists its flags`,
      commandLine(BIN, fixed),
    )
  }
}

/** `argv` with the leading words of an alias replaced by the command they stand for; unchanged when none is. */
function expandAlias(
  argv: readonly string[],
  words: readonly { value: string; index: number }[],
  operations: readonly Operation[],
): { argv: string[]; notice?: Notice } {
  const aliases = aliasesOf(operations)
  for (const length of [2, 1]) {
    const leading = words.slice(0, length)
    const used = leading.map((word) => word.value).join(' ')
    const alias = aliases.find((entry) => entry.from === used)
    const first = leading[0]
    if (!alias || !first || leading.length < length) continue
    const dropped = new Set(leading.map((word) => word.index))
    const expanded = argv.flatMap((word, i) => (i === first.index ? alias.to.split(' ') : dropped.has(i) ? [] : [word]))
    return {
      argv: expanded,
      notice: {
        kind: 'alias',
        message: `${BIN} ${alias.from} is now ${BIN} ${alias.to}`,
        fix: commandLine(BIN, expanded),
      },
    }
  }
  return { argv: [...argv] }
}

/** The flags of `issue schema`, which takes no argument. */
export function parseIssueSchema(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    options: { format: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
    allowPositionals: false,
  })
}

/** The flags of the verbs `run` answers itself (`version`, `role list|get`). */
export function parseOwnVerb(argv: readonly string[]) {
  return parseArgs({ args: [...argv], options: FIRST_STAGE, allowPositionals: true, strict: true })
}

/** `factory issue schema`: the filing contract, plain by default (it is read by people), JSON with `--format json`. */
function issueSchemaVerb(argv: readonly string[], io: Io): number {
  let values: { format?: string }
  try {
    values = parseIssueSchema(argv).values
  } catch (error) {
    throw usage(error instanceof Error ? error.message : String(error), `${BIN} issue schema [--format json|plain]`)
  }
  const format = formatOf(values.format ?? 'plain')
  io.out(render(format, filingContract(), filingGuide()))
  return EXIT.ok
}

/**
 * Runs one invocation and returns its exit code. Nothing asks anything. `operations` is the generated table (a test passes its own).
 * A call that asks for JSON holds its waits and notices until its end is known; `follow` streams, so it holds none.
 */
export async function run(argv: string[], io: Io, operations: readonly Operation[] = OPERATIONS): Promise<number> {
  if (io.held || argv[0] === 'follow' || !asksForJson(argv)) return dispatch(argv, io, operations)
  const held = new HeldLines((text) => io.err(text))
  const code = await dispatch(argv, { ...io, held }, operations)
  held.end(code)
  return code
}

async function dispatch(argv: string[], io: Io, operations: readonly Operation[]): Promise<number> {
  // `find` is the short word for `read find`, the one verb used without its noun
  if (argv[0] === 'find') return run(['read', ...argv], io, operations)
  try {
    const verbHelp = handWrittenHelp(argv, operations)
    if (verbHelp) {
      io.out(verbHelp)
      return EXIT.ok
    }
    // `slot run` passes everything after `--` to its command, so it reads its own arguments.
    if (argv[0] === 'slot') return await slotVerb(argv.slice(1), io)
    if (argv[0] === 'deploy-lock') {
      const lead = remoteLeadIn(io.env)
      if (!lead) return await deployLockVerb(argv.slice(1), io)
      return await remoteDeployVerb(lockArgs(argv.slice(1), 'deploy'), { io, lead })
    }
    if (argv[0] === 'merge-lock') return await deployLockVerb(argv.slice(1), io, 'merge')
    // everything after `--` is the relayed program's, so it reads its own arguments
    if (argv[0] === 'relay') return await relayVerb(argv.slice(1), io)
    if (argv[0] === 'land') {
      const lead = remoteLeadIn(io.env)
      return lead ? await remoteLandVerb(argv.slice(1), { io, lead }) : await landVerb(argv.slice(1), io)
    }
    if (argv[0] === 'lead' && argv[1] === 'check-room') return await checkRoomVerb(argv.slice(2), io)
    if (argv[0] === 'follow') return await followVerb(argv.slice(1), io)
    if (argv[0] === 'retro') return await retroVerb(argv.slice(1), io)
    if (argv[0] === 'issue' && argv[1] === 'schema') return issueSchemaVerb(argv.slice(2), io)
    if (argv[0] === 'away' && argv[1] === 'check') return await awayCheckVerb(argv.slice(2), io)
    if (argv[0] === 'artifact' && argv[1] === 'check') return await artifactCheckVerb(argv.slice(2), io)
    if (argv[0] === 'mark' && argv[1] === 'doctor') return await markDoctorVerb(argv.slice(2), io)
    if (argv[0] === 'thread' && argv[1] === 'doctor') return await threadDoctorVerb(argv.slice(2), io)
    if (argv[0] === 'queue' && argv[1] === 'next') return await queueNextVerb(argv.slice(2), io)
    if (argv[0] === 'queue' && argv[1] === 'places') return await queuePlacesVerb(argv.slice(2), io)
    if (argv[0] === 'queue' && argv[1] === 'lend') return await queueLendVerb(argv.slice(2), io)
    if (argv[0] === 'plan' && ['schema', 'new', 'put', 'promote', 'shelve', 'check', 'graph'].includes(argv[1] ?? ''))
      return await planVerb(argv.slice(1), io)
    if (argv[0] === 'plan' && argv[1] === 'split') return await planSplitVerb(argv.slice(2), io)
    if (argv[0] === 'plan' && argv[1] === 'tidy') return await planTidyVerb(argv.slice(2), io)
    if (argv[0] === 'project' && (argv[1] === 'schema' || argv[1] === 'check'))
      return await projectVerb(argv.slice(1), io)
    if (argv[0] === 'about' && (argv[1] === 'list' || argv[1] === 'render' || argv[1] === 'schema'))
      return await aboutVerb(argv.slice(1), io)
    if (argv[0] === 'schema' && argv[1] === '--index') {
      if (argv.length > 2) throw usage(`usage: ${BIN} schema --index`)
      io.out(schemaIndex(operations))
      return EXIT.ok
    }
    if (argv[0] === 'thread' && argv[1] === 'show' && showsThing(argv.slice(2))) {
      await showThing(argv.slice(2), operations, io)
      return EXIT.ok
    }
    if (argv[0] === 'thread' && isThreadVerb(argv[1])) {
      await threadVerb(argv[1], argv.slice(2), operations, io)
      return EXIT.ok
    }
    if (argv[0] === 'plan' && argv[1] === 'merge') return planMergeVerb(argv.slice(2), io)
    if (argv[0] === 'plan' && argv[1] === 'merge-blocks') return mergeBlocksVerb(argv.slice(2))
    if (argv[0] === 'door' && argv[1] === 'token') return doorTokenVerb(argv.slice(2), io)
    // Stage 1 finds the command; flags it does not know are left for stage 2, which knows the command's own.
    const tokens = parseArgs({ args: argv, options: FIRST_STAGE, allowPositionals: true, strict: false, tokens: true })
    const positionals = tokens.tokens.flatMap((token) =>
      token.kind === 'positional' ? [{ value: token.value, index: token.index }] : [],
    )
    const found = positionals.map((word) => word.value)
    const op = operations.find((o) => o.command[0] === found[0] && o.command[1] === found[1])
    if (op) {
      // Clear intent is answered, not refused: each correction says what it read and the command it ran (stderr, one line).
      const flags = correctFlags(op, argv)
      let parsed = parseOperation(op, flags.argv)
      const moved = positionalAsFlag(
        op,
        flags.argv,
        parsed.tokens.flatMap((token) =>
          token.kind === 'positional' ? [{ value: token.value, index: token.index }] : [],
        ),
      )
      if (moved) parsed = parseOperation(op, moved.argv)
      for (const { notice, partial } of [...flags.notices, ...(moved?.notices ?? [])]) {
        const say = op.method === 'GET' && !partial ? sayInPassing : sayNotice
        say(io, `${noticeLine(notice)}\n`)
      }
      if (parsed.values.help) {
        io.out(parsed.values.full ? fullHelp(op) : shortHelp(op))
        return EXIT.ok
      }
      if (parsed.values.full && !extensionOf(op)?.full) {
        throw usage(
          `${op.command.join(' ')}: --full goes with --help`,
          '',
          `${BIN} ${op.command.join(' ')} --help --full`,
        )
      }
      if (parsed.values.schema) {
        if (!op.body || !op.bodySchema) throw usage(`${op.command.join(' ')} takes no body`)
        io.out(JSON.stringify(bodyJsonSchema(op), null, 2))
        return EXIT.ok
      }
      const given = parsed.values.format
      const format = formatOf(typeof given === 'string' ? given : undefined)
      const verb = op.operationId === 'issue.show' ? issueShowVerb : runOperation
      await verb(
        op,
        {
          args: parsed.positionals.slice(2),
          flags: parsed.values as Record<string, FlagValue>,
          order: parsed.tokens.flatMap((token) =>
            token.kind === 'option' && token.value !== undefined ? [{ flag: token.name, value: token.value }] : [],
          ),
          format,
        },
        io,
      )
      return EXIT.ok
    }
    const expanded = expandAlias(argv, positionals, operations)
    if (expanded.notice) {
      sayInPassing(io, `${noticeLine(expanded.notice)}\n`)
      return await run(expanded.argv, io, operations)
    }
    const replacement = retiredHint(found)
    if (replacement) throw usage(`${BIN} ${found.slice(0, 3).join(' ')} is retired`, `use: ${replacement}`)
    let parsed: ReturnType<typeof parseOwnVerb>
    try {
      parsed = parseOwnVerb(argv)
    } catch (error) {
      throw usage(error instanceof Error ? error.message : String(error), `${BIN} --help lists the flags`)
    }
    const words = parsed.positionals
    if (parsed.values.help || !words.length) {
      const all = parsed.values.all === true
      // A group lists a lead and a member only what it may call.
      const caller = callerOf(io.env)
      const own = !all && (caller === 'agent' || caller === 'member') ? caller : undefined
      const group = words.length === 1 ? groupHelp(words[0] ?? '', entriesOf(operations, own)) : null
      io.out(group ?? help(operations, io.env, all))
      return EXIT.ok
    }
    const format = formatOf(parsed.values.format)

    if (words.length === 1 && words[0] === 'version') {
      const release = releaseOf(io.execPath?.() ?? process.execPath)
      io.out(
        release
          ? render(format, { version: pkg.version, release }, `${pkg.version} ${release}`)
          : render(format, { version: pkg.version }, pkg.version),
      )
      return EXIT.ok
    }
    if (words[0] === 'role') {
      await roleVerb(words, format, io)
      return EXIT.ok
    }
    throw usage(`unknown command: ${words.join(' ')}`, `${BIN} --help lists the commands`, `${BIN} --help`)
  } catch (error) {
    const failure =
      error instanceof FactoryError
        ? error
        : new FactoryError('general', error instanceof Error ? error.message : String(error))
    io.held?.write()
    io.err(`${failure.toErrorLine()}\n`)
    return failure.exitCode
  }
}
