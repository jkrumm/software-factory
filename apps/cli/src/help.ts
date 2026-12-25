import { VERB_DOCS } from '@software-factory/contract'
import { fieldNotes, KIND_HINT } from './body-schema.ts'
import { boundWords, type BodyField, extensionOf, type Operation, type QueryBound } from './operation.ts'

/**
 * The help of one verb. `--help` is short enough to read before every call (at most 2 KB): usage, the example of the verb
 * table, the flags and at most three rule lines. `--help --full` is the whole text.
 */

const BIN = 'factory'

export function usageOf(op: Operation): string {
  return [
    ...op.command,
    ...op.pathParams.map((name) => `<${name}>`),
    ...op.args.map((name) => (op.queryParams.includes(name) && !extensionOf(op)?.words ? `[${name}]` : `<${name}>`)),
  ].join(' ')
}

const docOf = (command: string) => VERB_DOCS.find((doc) => doc.command === command)

/** The `example:` line of a verb; empty for a verb with no entry in the verb table. */
export const exampleLine = (command: string): string => {
  const doc = docOf(command)
  return doc ? `example: ${doc.example}` : ''
}

/** `--state <open|closed|all>`, `--limit <n>  integer from 1 to 500`, `--repo <text>  1-200 characters`: what the contract allows. */
function queryBoundHelp(bound: QueryBound): string {
  const hint = bound.values ? `<${bound.values.join('|')}>` : bound.numeric ? '<n>' : '<text>'
  const note = [
    ...(bound.numeric === 'integer' ? ['integer'] : []),
    boundWords(bound.min, bound.max),
    boundWords(bound.minLength, bound.maxLength, 'characters'),
  ].filter(Boolean)
  return `--${bound.name} ${hint}${note.length ? `  ${note.join(' ')}` : ''}`
}

const flagHelp = (op: Operation, field: BodyField): string => {
  if (op.bodySchema) {
    const { hint, notes } = fieldNotes(op, field)
    return [`--${field.flag} ${hint}`, field.required ? 'required' : '', ...notes].filter(Boolean).join('  ')
  }
  return [
    `--${field.flag} ${field.untyped ? '<text|json>' : KIND_HINT[field.kind]}`,
    field.required ? 'required' : '',
    field.repeatable ? 'repeatable' : '',
  ]
    .filter(Boolean)
    .join('  ')
}

/** The flags the contract gives a verb, one line each; the flags every verb has are added by each help. */
function ownFlags(op: Operation): string[] {
  return [
    ...op.queryParams
      .filter((name) => !op.args.includes(name))
      .map((name) => {
        const bare = op.queryFlags.find((flag) => flag.name === name)
        if (op.issueParams?.includes(name)) return `--${name} <issue-id>  issue_<n> or a bare <n>`
        const bound = op.queryBounds?.find((b) => b.name === name)
        if (bound) return queryBoundHelp(bound)
        return bare?.boolean ? `--${name} [true|false]` : bare ? `--${name}` : `--${name} <text>`
      }),
    ...op.bodyFields.filter((field) => !op.args.includes(field.name)).map((field) => flagHelp(op, field)),
    ...(extensionOf(op)?.flags ?? []).map((flag) => `--${flag.name} <text>  repeatable  ${flag.help}`),
  ]
}

/** `--help --full`: the usage line, the summary, every flag with its marks and all the verb says beyond its contract. */
export function fullHelp(op: Operation): string {
  const flags = [
    ...ownFlags(op),
    ...(op.body ? ['--body <json>  the whole body as JSON (- is stdin, @file a file); a flag overrides its key'] : []),
    ...(op.body && op.bodySchema ? ["--schema  print the body's JSON Schema and exit"] : []),
    '--format json|plain',
    '--all  --format plain prints in full, not cut at 8 KB',
  ]
  const extra = extensionOf(op)?.help
  const notes = op.bodyFields.some((field) => field.kind === 'string' || field.kind === 'json')
    ? ["A string or JSON value: '-' reads stdin, '@path' a file ('@@x' is the text '@x').", '']
    : []
  return [
    `usage: ${BIN} ${usageOf(op)} [flags]`,
    '',
    op.summary,
    '',
    'flags:',
    ...flags.map((f) => `  ${f}`),
    '',
    ...notes,
    ...(extra ? [extra, ''] : []),
  ].join('\n')
}

/** An extension text this short is a rule line of its own; a longer one states its rules in `rules`. */
const SHORT_TEXT = 300

/** `factory issue close --help`. */
export function shortHelp(op: Operation): string {
  const command = op.command.join(' ')
  const extension = extensionOf(op)
  const text = extension?.help
  const rules: readonly (string | undefined)[] = extension?.rules ?? (text && text.length <= SHORT_TEXT ? [text] : [])
  const flags = [
    ...ownFlags(op),
    ...(op.body ? [`--body <json>  ${op.bodySchema ? '--schema  ' : ''}(a value '-' is stdin, '@path' a file)`] : []),
    '--format json|plain  --all',
  ]
  return [
    `usage: ${BIN} ${usageOf(op)} [flags]`,
    ...[docOf(command)?.line, exampleLine(command)].filter(Boolean),
    '',
    'flags:',
    ...flags.map((f) => `  ${f}`),
    '',
    ...(rules.length ? [...rules, ''] : []),
    `all of it: ${BIN} ${command} --help --full`,
    '',
  ].join('\n')
}
