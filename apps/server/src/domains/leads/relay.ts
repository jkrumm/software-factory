/**
 * What a lead on another machine may run on the mini (`factory relay <program>`): an allow list per program, one entry of
 * `PROGRAMS` each, never a general shell. The programs read files by name on the machine they run on, so an argument that
 * names one is refused here, before anything runs.
 */

import type { Result } from '../../kernel/result.ts'

export interface AgwRun {
  exit: number
  stdout: string
  stderr: string
}

/** A program to start on the mini, and how long it may take. */
export interface RelayCall {
  program: RelayedProgram
  argv: readonly string[]
  cwd: string
  stdin?: string
  limitMs: number
}

/** The programs the mini runs for a lead besides agw, under its own login and with none of the server's environment. */
export interface RelayPrograms {
  /** `owner/name` of the repo's GitHub origin */
  slug(repo: string): Promise<Result<string>>
  run(call: RelayCall): Promise<Result<AgwRun>>
  /** what it writes as it writes it, and last its exit code: one `RelayEvent` per line */
  stream(call: RelayCall): Result<ReadableStream<Uint8Array>>
}

export type RelayedProgram = 'gh' | 'rollhook'

/** A picture of a page of the live Console, as the mini takes it. */
export interface ConsoleShot {
  /** path and query on the Console, from its root */
  path: string
  width: number
  height: number
  theme: 'dark' | 'light'
  /** names of things clicked in turn before the picture */
  taps: readonly string[]
}

export interface ConsoleCamera {
  /** loads the page in a browser that can only read, and answers the PNG (base64) and the words of its main area */
  take(shot: ConsoleShot): Promise<Result<{ png: string; text: string }>>
}

/** A prepared job's dir: every file of it but the tree, which the caller checks out itself. */
export interface JobFile {
  path: string
  base64: string
}

/** agw on the mini, and the job dirs it prepared. */
export interface RelayAgw {
  run(input: { argv: readonly string[]; cwd: string; stdin?: string }): Promise<Result<AgwRun>>
  /** notes which Issue's lead prepared the job, and reads its files */
  take(jobDir: string, issue: number): Promise<Result<JobFile[]>>
  /** the Issue noted on a job dir; null: no lead prepared it, or it is gone */
  preparedBy(jobDir: string): Promise<Result<number | null>>
}

/** The one line that answers what is not relayed: nothing runs. */
export interface Refused {
  kind: 'refused'
  why: string
}

/** A call of gh or rollhook: streamed, with the repo the server adds. */
export interface Streamed {
  kind: 'stream'
  program: RelayedProgram
  limitMs: number
  /** the pull request the call names, which the server holds to the attempt's own before it runs */
  own?: { selector: string | undefined }
  /** null where the program needs no repo */
  needsSlug: boolean
  argv(at: { slug: string; branch: string; own?: string }): string[] | Refused
}

export interface Relayed {
  kind: 'run'
  /** where it runs: the attempt's twin, `fetched` brought to the pushed branch first; else the mini's repo */
  at: 'fetched' | 'twin' | 'repo'
  /** a prepared job comes back with its files */
  prepare: boolean
  /** the review job the call names, which must be one this Issue's lead prepared */
  job?: string
  argv(at: { cwd: string; account: string | null }): string[]
}

export interface Shot {
  kind: 'shot'
  shot: ConsoleShot
}

/** Answered by the server itself, with nothing run. */
export interface Help {
  kind: 'help'
  text: string
}

export type RelayPlan = Refused | Relayed | Streamed | Shot | Help

interface Verb {
  values: readonly string[]
  /** short flags, as their long names */
  short?: Readonly<Record<string, string>>
  switches?: readonly string[]
  /** the first positional is a job id */
  job?: 'required' | 'optional'
  /** takes `--account`, which is the attempt's own */
  account?: boolean
}

const CHANGES = ['idempotency-key', 'format']

const REVIEW: Readonly<Record<string, Verb>> = {
  route: { values: ['cwd', 'base', 'head', 'min', 'format'] },
  prepare: {
    values: ['cwd', 'scope', 'pr', 'branch', 'context', 'min', 'thread', 'account', 'session', ...CHANGES],
    switches: ['commit'],
    account: true,
  },
  submit: {
    values: ['cwd', 'attempt', 'reply', 'account', 'reviewer', 'session', ...CHANGES],
    switches: ['commit'],
    job: 'required',
    account: true,
  },
  dispose: { values: ['cwd', 'all-open', 'reason', ...CHANGES], switches: ['commit'], job: 'required' },
  status: { values: ['cwd', 'format'], job: 'optional' },
  covered: { values: ['cwd', 'range', 'format'] },
  cancel: { values: ['cwd', ...CHANGES], switches: ['commit'], job: 'required' },
}

/** The agw reads besides review, web and research; each flag list is the verb's own, none of them takes a file. */
const READS: Readonly<Record<string, Verb>> = {
  'prose-gate': { values: ['original', 'rewrite', 'language', 'format', 'wait', 'idempotency-key'] },
  otel: { values: ['env', 'since', 'format', 'wait', 'idempotency-key'] },
  'hdx tools': { values: ['env', 'max-chars', 'format'] },
  'hdx query': { values: ['env', 'max-chars', 'format'] },
  'hdx guide': { values: ['env', 'max-chars', 'format'] },
  'hdx link': { values: ['env', 'last', 'format'] },
}

const WEB = new Set(['ask', 'docs', 'fetch', 'package', 'read', 'search', 'youtube'])

const refused = (why: string): Refused => ({ kind: 'refused', why })

const onMini = (argv: readonly string[]): Refused =>
  refused(
    `agw ${argv.slice(0, 2).join(' ')} runs on the mini only; a lead here has agw review, web, research, prose-gate, hdx reads and otel through its socket`,
  )

/** Why an argument would be read as a file of the mini's disk; null: it would not. */
function fileOf(token: string): string | null {
  const value = token.startsWith('-') && token.includes('=') ? token.slice(token.indexOf('=') + 1) : token
  if (value.startsWith('@'))
    return `'${value.slice(0, 80)}' is read as a file, and it would be the mini's: pass the text itself, not starting with @`
  if (token === '--input' || token.startsWith('--input='))
    return '--input reads a file of the mini, which is not relayed'
  return null
}

const isHelp = (token: string): boolean => token === '--help' || token === '-h'

/** As it was given: nothing in it names a checkout, a job or an account. */
const asGiven = (argv: readonly string[], at: Relayed['at']): Relayed => ({
  kind: 'run',
  at,
  prepare: false,
  argv: () => [...argv],
})

/** What a lead may call that only the mini has: refused with nothing run. */
const MINI_ONLY = new Set(['docker', 'ssh', 'secrets-run', 'playwright-cli', 'shared-chrome', 'launchctl'])

const PROGRAMS: Readonly<Record<string, (argv: readonly string[]) => RelayPlan>> = {
  agw: planAgw,
  gh: planGh,
  rollhook: planRollhook,
  'console-shot': planConsoleShot,
  // `make verify` is a request of its own (`lead-requests.ts`); what reaches the relay is what that one does not take
  make: (argv) =>
    refused(`make ${argv.join(' ').slice(0, 80)}: the mini runs verify and verify-* targets alone, with no other word`),
}

/** The names of the two tables, which each need a probe of a lead host (`config/lead-parity.json`). */
export const RELAYED_PROGRAMS: readonly string[] = Object.keys(PROGRAMS)
export const MINI_ONLY_PROGRAMS: readonly string[] = [...MINI_ONLY]

export function planRelay(program: string, argv: readonly string[]): RelayPlan {
  const plan = Object.hasOwn(PROGRAMS, program) ? PROGRAMS[program] : undefined
  if (!plan) return refused(MINI_ONLY.has(program) ? `${program} is not on this host` : `${program} is not relayed`)
  for (const token of argv) {
    const file = fileOf(token)
    if (file) return refused(file)
  }
  return plan(argv)
}

const SHOT_HELP = `console-shot <path> [--width 1800] [--height 1200] [--theme dark|light] [--tap <name>]...
A picture of a page of the live Console, taken on the mini, and the words of its main area. The browser only reads.
--tap clicks the button, link, tab or text of that name, in the order given, before the picture.
`

const SHOT: Verb = { values: ['width', 'height', 'theme', 'tap'] }
const MAX_TAPS = 8

function planConsoleShot(argv: readonly string[]): RelayPlan {
  if (argv.some(isHelp)) return { kind: 'help', text: SHOT_HELP }
  const words = wordsOf('console-shot', SHOT, argv)
  if ('kind' in words) return words
  const [path, ...more] = words.positionals
  if (path === undefined || more.length) return refused('console-shot: name one path of the Console, like /limits')
  // a second slash or a backslash would name another host
  if (!/^\/(?![/\\])[^\\\s]*$/.test(path))
    return refused(`console-shot: ${path.slice(0, 80)} is not a path of the Console`)
  const value = (name: string) => words.flags.findLast(([one]) => one === name)?.[1]
  const size = (name: string, fallback: number, most: number): number | null => {
    const given = value(name)
    const read = given === undefined ? fallback : Number(given)
    return Number.isInteger(read) && read >= 320 && read <= most ? read : null
  }
  const width = size('width', 1800, 2560)
  const height = size('height', 1200, 4000)
  if (width === null || height === null)
    return refused('console-shot: --width is 320 to 2560 and --height 320 to 4000, in CSS pixels')
  const theme = value('theme') ?? 'dark'
  if (theme !== 'dark' && theme !== 'light') return refused('console-shot: --theme is dark or light')
  const taps = words.flags.flatMap(([name, tap]) => (name === 'tap' && tap ? [tap] : []))
  if (taps.length > MAX_TAPS) return refused(`console-shot: at most ${MAX_TAPS} taps`)
  return { kind: 'shot', shot: { path, width, height, theme, taps } }
}

function planAgw(argv: readonly string[]): RelayPlan {
  const [group, verb] = argv
  // `run wait` is the command research prints when it is still running
  const read =
    group === 'research' ? 'twin' : group === 'web' && verb !== undefined && WEB.has(verb) ? 'twin' : undefined
  if (read || (group === 'run' && verb === 'wait')) {
    const own = argv.find((token) => /^--(cwd|account)(=|$)/.test(token))
    return own ? refused(`agw ${group}: ${own.slice(0, 80)} is the mini's to set`) : asGiven(argv, read ?? 'repo')
  }
  const named = group === 'hdx' ? `hdx ${verb}` : (group ?? '')
  const reading = Object.hasOwn(READS, named) ? READS[named] : undefined
  if (reading) {
    const at = group === 'hdx' ? 2 : 1
    const rest = argv.slice(at)
    if (rest.some(isHelp)) return asGiven([...argv.slice(0, at), '--help'], 'repo')
    const words = wordsOf(`agw ${named}`, reading, rest)
    if ('kind' in words) return words
    // prose-gate takes its text by flag or stdin: a word of its own would be read as a file
    if (group === 'prose-gate' && words.positionals.length)
      return refused('agw prose-gate takes its text by flag or stdin')
    return asGiven(argv, 'repo')
  }
  const rule = group === 'review' && verb !== undefined && Object.hasOwn(REVIEW, verb) ? REVIEW[verb] : undefined
  if (!rule || verb === undefined) return onMini(argv)
  const rest = argv.slice(2)
  // agw's own parser decides what else such a call would do, so nothing else of it goes along
  if (rest.some(isHelp)) return asGiven(['review', verb, '--help'], 'repo')
  return planReview(verb, rule, rest)
}

interface Words {
  positionals: string[]
  /** a switch holds null */
  flags: [string, string | null][]
}

/** Only the flags the verb names: exact long ones, and short ones it spells out, never bundled. */
function wordsOf(what: string, rule: Verb, tokens: readonly string[]): Words | Refused {
  const words: Words = { positionals: [], flags: [] }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] ?? ''
    if (!token.startsWith('-') || token === '-') {
      words.positionals.push(token)
      continue
    }
    const eq = token.indexOf('=')
    const spelled = token.slice(0, eq < 0 ? undefined : eq)
    const name = spelled.startsWith('--') ? spelled.slice(2) : rule.short?.[spelled.slice(1)]
    if (name !== undefined && rule.switches?.includes(name)) {
      words.flags.push([name, eq < 0 ? null : token.slice(eq + 1)])
      continue
    }
    if (name === undefined || !rule.values.includes(name))
      return refused(`${what}: ${token.slice(0, 80)} is not a flag the relay knows`)
    const value = eq < 0 ? tokens[++i] : token.slice(eq + 1)
    if (value === undefined) return refused(`${what}: --${name} needs a value`)
    words.flags.push([name, value])
  }
  return words
}

/** Only what was committed and pushed is in the twin. */
function uncommitted(words: Words): string | null {
  const flag = (name: string) => words.flags.findLast(([one]) => one === name)?.[1]
  if (flag('pr') !== undefined) return '--pr is not relayed: name the range (--scope <base>..HEAD) or --branch'
  const scope = flag('scope')
  if (scope === 'uncommitted' || (scope === undefined && flag('branch') === undefined))
    return 'the mini sees pushed commits alone: commit, then --scope <base>..HEAD or --branch'
  return null
}

function planReview(verb: string, rule: Verb, tokens: readonly string[]): RelayPlan {
  const words = wordsOf(`agw review ${verb}`, rule, tokens)
  if ('kind' in words) return words
  if (verb === 'prepare') {
    const why = uncommitted(words)
    if (why) return refused(why)
  }
  const job = rule.job ? words.positionals[0] : undefined
  if (rule.job === 'required' && job === undefined) return refused(`agw review ${verb}: name the job`)
  const prepare = verb === 'prepare'
  // the answer is read here for the job's files, so it is JSON whatever was asked
  const replaced = new Set(['cwd', ...(rule.account ? ['account'] : []), ...(prepare ? ['format'] : [])])
  return {
    kind: 'run',
    at: verb === 'prepare' || verb === 'covered' ? 'fetched' : 'twin',
    prepare,
    ...(job === undefined ? {} : { job }),
    argv: ({ cwd, account }) => [
      'review',
      verb,
      ...words.positionals,
      ...words.flags
        .filter(([name]) => !replaced.has(name))
        .map(([name, value]) => (value === null ? `--${name}` : `--${name}=${value}`)),
      `--cwd=${cwd}`,
      ...(rule.account && account !== null ? [`--account=${account}`] : []),
      ...(prepare ? ['--format=json'] : []),
    ],
  }
}

const QUICK_MS = 5 * 60_000
/** A watch ends by itself; this stops one that does not. */
const WATCH_MS = 60 * 60_000
/** Each refresh of `gh run watch` costs about 7 requests of the hour the server and every lead share. */
const WATCH_INTERVAL = '--interval=60'

/** The flags of each gh verb a lead may run (`gh <verb> --help`); one that opens a browser or reads a file is left out. */
const GH: Readonly<Record<string, Verb & { most: number }>> = {
  'run list': {
    most: 0,
    values: ['branch', 'commit', 'created', 'event', 'jq', 'json', 'limit', 'status', 'template', 'user', 'workflow'],
    switches: ['all'],
    short: {
      a: 'all',
      b: 'branch',
      c: 'commit',
      e: 'event',
      q: 'jq',
      L: 'limit',
      s: 'status',
      t: 'template',
      u: 'user',
      w: 'workflow',
    },
  },
  'run view': {
    most: 1,
    values: ['attempt', 'job', 'jq', 'json', 'template'],
    switches: ['exit-status', 'log', 'log-failed', 'verbose'],
    short: { a: 'attempt', j: 'job', q: 'jq', t: 'template', v: 'verbose' },
  },
  'run watch': { most: 1, values: ['interval'], switches: ['compact', 'exit-status'], short: { i: 'interval' } },
  'run rerun': { most: 1, values: ['job'], switches: ['debug', 'failed'], short: { d: 'debug', j: 'job' } },
  'pr view': {
    most: 1,
    values: ['jq', 'json', 'template'],
    switches: ['comments'],
    short: { c: 'comments', q: 'jq', t: 'template' },
  },
  'pr list': {
    most: 0,
    values: ['author', 'base', 'head', 'jq', 'json', 'label', 'limit', 'state', 'template'],
    switches: ['draft'],
    short: {
      A: 'author',
      B: 'base',
      H: 'head',
      q: 'jq',
      l: 'label',
      L: 'limit',
      s: 'state',
      t: 'template',
      d: 'draft',
    },
  },
  'pr checks': {
    most: 1,
    values: ['interval', 'jq', 'json', 'template'],
    switches: ['fail-fast', 'required', 'watch'],
    short: { i: 'interval', q: 'jq', t: 'template' },
  },
  'pr diff': { most: 1, values: ['color', 'exclude'], switches: ['name-only', 'patch'], short: { e: 'exclude' } },
  'pr edit': {
    most: 1,
    values: ['add-label', 'body', 'body-file', 'remove-label', 'title'],
    short: { b: 'body', F: 'body-file', t: 'title' },
  },
  'workflow run': {
    most: 1,
    values: ['raw-field', 'ref'],
    short: { f: 'raw-field', r: 'ref' },
  },
}

const GH_API: Verb = {
  values: ['header', 'jq', 'method', 'template'],
  switches: ['include', 'paginate', 'silent', 'slurp'],
  short: { H: 'header', i: 'include', q: 'jq', t: 'template', X: 'method' },
}

/** A selector that names something of this repo: an id, a branch or a file, never a URL or `owner:branch`. */
const LOCAL_SELECTOR = /^[A-Za-z0-9._][A-Za-z0-9._/-]*$/

const spelledOut = (flags: Words['flags']): string[] =>
  flags.map(([name, value]) => (value === null ? `--${name}` : `--${name}=${value}`))

function planGh(argv: readonly string[]): RelayPlan {
  const [group, verb] = argv
  if (group === 'api') return planGhApi(argv.slice(1))
  const named = `${group} ${verb}`
  const rule = Object.hasOwn(GH, named) ? GH[named] : undefined
  if (!rule) return refused(`gh ${argv.slice(0, 2).join(' ').slice(0, 80)} runs on the mini only`)
  const words = wordsOf(`gh ${named}`, rule, argv.slice(2))
  if ('kind' in words) return words
  const [selector, ...more] = words.positionals
  if (words.positionals.length > rule.most) return refused(`gh ${named}: ${more[0] ?? selector} is one word too many`)
  if (selector !== undefined && (!LOCAL_SELECTOR.test(selector) || selector.includes('..')))
    return refused(`gh ${named}: ${selector.slice(0, 80)} is not an id or a name of this repo`)
  const value = (name: string) => words.flags.findLast(([one]) => one === name)?.[1]
  if (named === 'pr edit' && value('body-file') !== undefined && value('body-file') !== '-')
    return refused('gh pr edit: --body-file reads a file of the mini: pass --body-file - and the text on stdin')
  const watches = named === 'run watch' || (named === 'pr checks' && words.flags.some(([name]) => name === 'watch'))
  const flags = spelledOut(words.flags)
  if (named === 'run watch' && value('interval') === undefined) flags.push(WATCH_INTERVAL)
  // with --repo gh takes no current branch for a pull request, so it is named
  const onBranch = group === 'pr' && rule.most === 1
  return {
    kind: 'stream',
    program: 'gh',
    limitMs: watches ? WATCH_MS : QUICK_MS,
    needsSlug: true,
    ...(named === 'pr edit' ? { own: { selector } } : {}),
    argv: ({ slug, branch, own }) => {
      const one = own ?? selector ?? (onBranch ? branch : undefined)
      return [group ?? '', verb ?? '', ...(one === undefined ? [] : [one]), ...flags, `--repo=${slug}`]
    },
  }
}

/** `gh api` as a GET under the lead's own repo: a field or a body would make it a write, and neither flag is known. */
function planGhApi(tokens: readonly string[]): RelayPlan {
  const words = wordsOf('gh api', GH_API, tokens)
  if ('kind' in words) return words
  for (const [name, value] of words.flags) {
    if (name === 'method' && value?.toUpperCase() !== 'GET') return refused(`gh api: only GET is relayed, not ${value}`)
    if (name === 'header' && !/^accept:/i.test(value ?? '')) return refused('gh api: only an Accept header is relayed')
  }
  const [path, ...more] = words.positionals
  if (path === undefined || more.length) return refused('gh api: name one path under the repo')
  return {
    kind: 'stream',
    program: 'gh',
    limitMs: QUICK_MS,
    needsSlug: true,
    argv: ({ slug }) => {
      const under = ownPath(path, slug)
      return under === null
        ? refused(`gh api: ${path.slice(0, 80)} is not a path under repos/${slug}`)
        : ['api', under, ...spelledOut(words.flags)]
    },
  }
}

/** The path under the lead's repo, `{owner}/{repo}` filled in; null: it is another's, or leaves the repo. */
function ownPath(path: string, slug: string): string | null {
  const given = path.replace(/^\//, '').replace(/^repos\/\{owner\}\/\{repo\}/, `repos/${slug}`)
  const root = `repos/${slug}`
  const under = given === root || given.startsWith(`${root}/`) || given.startsWith(`${root}?`)
  const [route = ''] = given.split('?')
  return under && !/(^|\/)\.\.?(\/|$)|%2e|%2f|\\|#/i.test(route) ? given : null
}

/** rollhook's read verbs (`rollhook --help`); deploy, ship and rollback are not among them. */
const ROLLHOOK: Readonly<Record<string, Verb>> = {
  status: { values: ['format'], switches: ['check', 'full'] },
  jobs: { values: ['app', 'format', 'limit', 'service', 'status'], switches: ['full'] },
  logs: { values: ['format', 'service', 'tail'], switches: ['container', 'follow'] },
  why: { values: ['format'] },
  doctor: { values: ['format'] },
  verify: { values: ['format', 'sha', 'timeout'], switches: ['wait'] },
  version: { values: ['format'] },
}

function planRollhook(argv: readonly string[]): RelayPlan {
  const [verb = ''] = argv
  const rule = Object.hasOwn(ROLLHOOK, verb) ? ROLLHOOK[verb] : undefined
  if (!rule) return refused(`rollhook ${verb.slice(0, 80)} runs on the mini only; the read verbs are relayed`)
  const words = wordsOf(`rollhook ${verb}`, rule, argv.slice(1))
  if ('kind' in words) return words
  const watches = words.flags.some(([flag]) => flag === 'follow' || flag === 'wait')
  return {
    kind: 'stream',
    program: 'rollhook',
    limitMs: watches ? WATCH_MS : QUICK_MS,
    needsSlug: false,
    argv: () => [...argv],
  }
}
