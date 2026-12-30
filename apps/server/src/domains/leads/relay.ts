/**
 * What a lead on another machine may run of agw on the mini (`factory relay agw`). agw reads files by name on the machine
 * it runs on, so an argument that names one is refused here, before anything runs.
 */

import type { Result } from '../../kernel/result.ts'

export interface AgwRun {
  exit: number
  stdout: string
  stderr: string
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

export type RelayPlan = Refused | Relayed

interface Verb {
  values: readonly string[]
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

const WEB = new Set(['ask', 'docs', 'fetch', 'package', 'read', 'search', 'youtube'])

const refused = (why: string): Refused => ({ kind: 'refused', why })

const onMini = (argv: readonly string[]): Refused =>
  refused(
    `agw ${argv.slice(0, 2).join(' ')} runs on the mini only; a lead here has agw review, web and research through its socket`,
  )

/** Why an argument would be read as a file of the mini's disk; null: it would not. */
function fileOf(token: string): string | null {
  const value = token.startsWith('--') && token.includes('=') ? token.slice(token.indexOf('=') + 1) : token
  if (value.startsWith('@'))
    return `agw reads '${value.slice(0, 80)}' as a file, and it would be the mini's: pass the text itself, not starting with @`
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

export function planRelay(argv: readonly string[]): RelayPlan {
  for (const token of argv) {
    const file = fileOf(token)
    if (file) return refused(file)
  }
  const [group, verb] = argv
  // `run wait` is the command research prints when it is still running
  const read =
    group === 'research' ? 'twin' : group === 'web' && verb !== undefined && WEB.has(verb) ? 'twin' : undefined
  if (read || (group === 'run' && verb === 'wait')) {
    const own = argv.find((token) => /^--(cwd|account)(=|$)/.test(token))
    return own ? refused(`agw ${group}: ${own.slice(0, 80)} is the mini's to set`) : asGiven(argv, read ?? 'repo')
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

function wordsOf(verb: string, rule: Verb, tokens: readonly string[]): Words | Refused {
  const words: Words = { positionals: [], flags: [] }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] ?? ''
    if (!token.startsWith('-') || token === '-') {
      words.positionals.push(token)
      continue
    }
    const eq = token.indexOf('=')
    const name = token.slice(2, eq < 0 ? undefined : eq)
    if (token.startsWith('--') && rule.switches?.includes(name)) {
      words.flags.push([name, eq < 0 ? null : token.slice(eq + 1)])
      continue
    }
    if (!token.startsWith('--') || !rule.values.includes(name))
      return refused(`agw review ${verb}: ${token.slice(0, 80)} is not a flag the relay knows`)
    const value = eq < 0 ? tokens[++i] : token.slice(eq + 1)
    if (value === undefined) return refused(`agw review ${verb}: --${name} needs a value`)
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
  const words = wordsOf(verb, rule, tokens)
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
