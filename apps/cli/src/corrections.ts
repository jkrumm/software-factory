import { type Notice } from './exit.ts'
import { commandLine } from './fix.ts'
import { extensionOf, type Operation } from './operation.ts'

const BIN = 'factory'

/** The words `issue list --state` is typed with that mean "not finished": read as `open`. */
const OPEN_WORDS: readonly string[] = ['queued', 'running', 'waiting', 'active']

/** A read that takes an Issue as a flag, typed with the Issue as a positional: the command's words and the flag it is. */
const POSITIONAL_AS_FLAG: Readonly<Record<string, string>> = {
  'read chain': 'issue',
  'read sessions': 'issue',
}

const ISSUE_WORD = /^(?:issue_)?[1-9][0-9]*$/

export interface Correction {
  notice: Notice
  /** the answer lacks something the caller asked for, so it must be told even where a read's corrections are not */
  partial: boolean
}

export interface Corrected {
  argv: string[]
  notices: Correction[]
}

const nameOf = (word: string): string => (word.startsWith('--') ? (word.slice(2).split('=')[0] ?? '') : '')

function flagsOf(op: Operation): Set<string> {
  return new Set([
    ...op.queryParams,
    ...op.bodyFields.map((field) => field.flag),
    ...(extensionOf(op)?.flags ?? []).map((flag) => flag.name),
    ...Object.keys(extensionOf(op)?.flagAliases ?? {}),
  ])
}

/** The text of a flag at `argv[i]` and how many words it took: `--f v` is two, `--f=v` one; undefined when `--f` has no value. */
function valueAt(argv: readonly string[], i: number): { value: string; length: number } | undefined {
  const word = argv[i] ?? ''
  const equals = word.indexOf('=')
  if (equals !== -1) return { value: word.slice(equals + 1), length: 1 }
  const next = argv[i + 1]
  return next === undefined ? undefined : { value: next, length: 2 }
}

/** The flag-level corrections of one generated command; words from `--` on are never read. */
export function correctFlags(op: Operation, argv: readonly string[]): Corrected {
  const end = argv.indexOf('--')
  const own = end === -1 ? [...argv] : argv.slice(0, end)
  const tail = end === -1 ? [] : argv.slice(end)
  const known = flagsOf(op)
  const given = new Set(own.map(nameOf))
  const states = op.queryBounds?.find((bound) => bound.name === 'state')?.values
  const said: string[] = []
  const partial = new Set<string>()
  const out: string[] = []
  for (let i = 0; i < own.length; i++) {
    const word = own[i] ?? ''
    const name = nameOf(word)
    if (word === '--json' && !known.has('json') && !given.has('format')) {
      out.push('--format', 'json')
      said.push('--json read as --format json')
      continue
    }
    // `issue list` has no `--project`: the one Issue list a caller means by it is its repo, unless `--repo` is typed too
    if (name === 'project' && op.operationId === 'issue.list' && !known.has('project') && !given.has('repo')) {
      const project = valueAt(own, i)
      if (project?.value && !project.value.startsWith('--')) {
        out.push('--repo', project.value)
        said.push(`--project ${project.value} read as --repo ${project.value}`)
        i += project.length - 1
        continue
      }
    }
    const taken = name === 'attempt' || name === 'state' ? valueAt(own, i) : undefined
    if (name === 'attempt' && !known.has('attempt') && taken && /^[0-9]+$/.test(taken.value)) {
      said.push(`--attempt ${taken.value} dropped: ${op.command.join(' ')} takes no attempt`)
      i += taken.length - 1
      continue
    }
    if (name === 'state' && states && taken) {
      if (taken.value === 'all' && !states.includes('all')) {
        said.push(`--state all dropped: ${op.command.join(' ')} without --state lists every state`)
        i += taken.length - 1
        continue
      }
      if (op.operationId === 'issue.list' && OPEN_WORDS.includes(taken.value) && states.includes('open')) {
        out.push('--state', 'open')
        const message = `--state ${taken.value} read as --state open: there is no such state filter; --format plain shows each Issue's state`
        said.push(message)
        partial.add(message)
        i += taken.length - 1
        continue
      }
    }
    out.push(word)
  }
  return finish(argv, [...out, ...tail], said, partial)
}

function finish(
  original: readonly string[],
  corrected: string[],
  said: string[],
  partial: ReadonlySet<string> = new Set(),
): Corrected {
  const fix = commandLine(BIN, corrected)
  return {
    argv: original.length === corrected.length && said.length === 0 ? [...original] : corrected,
    notices: said.map((message) => ({ notice: { kind: 'correction', message, fix }, partial: partial.has(message) })),
  }
}

/**
 * `read sessions issue_4552` is `read sessions --issue issue_4552`: one Issue id left over after the command's words, on a
 * read that takes the Issue as a flag. `tokens` are the positionals of a parse of `argv`, `words` the command's own.
 */
export function positionalAsFlag(
  op: Operation,
  argv: readonly string[],
  positionals: readonly { value: string; index: number }[],
): Corrected | undefined {
  const flag = POSITIONAL_AS_FLAG[op.command.join(' ')]
  if (!flag || !op.queryParams.includes(flag)) return undefined
  const end = argv.indexOf('--')
  const mine = positionals.filter((word) => end === -1 || word.index < end)
  const extra = mine.slice(2 + op.pathParams.length + op.args.length)
  const [only] = extra
  if (extra.length !== 1 || !only || !ISSUE_WORD.test(only.value)) return undefined
  if (argv.some((word, i) => nameOf(word) === flag && (end === -1 || i < end))) return undefined
  const rest = argv.filter((_, i) => i !== only.index)
  const at = end === -1 ? rest.length : end - 1
  const corrected = [...rest.slice(0, at), `--${flag}`, only.value, ...rest.slice(at)]
  return finish(argv, corrected, [`positional ${only.value} read as --${flag} ${only.value}`])
}
