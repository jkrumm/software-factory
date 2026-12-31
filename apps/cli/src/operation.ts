import { sendPatient } from '@software-factory/client'
import {
  type CallerClass,
  ErrorBody,
  FILER_HEADER,
  filerHeader,
  Health,
  SENTENCE_RANGE,
  WORD_HEADER,
} from '@software-factory/contract'
import { basename } from 'node:path'
import type * as z from 'zod'
import { namedBody, replayableOf } from './ask-again.ts'
import { authHint, type Credential, credentialOf, tokenFromEnv } from './credentials.ts'
import { restartPatience } from './restart-wait.ts'
import { repoNameOfCheckout } from './checkout.ts'
import { endpointName, endpointOf } from './endpoint.ts'
import { FactoryError, kindForStatus, noticeLine, usage } from './exit.ts'
import { OPERATION_EXTENSIONS } from './filing.ts'
import { type HeldLines, sayInPassing, sayNotice } from './held.ts'
import { issueIdOf, normalizeBody, unknownBodyKeys, validateBody, wrapBody } from './body-schema.ts'
import { commandLine } from './fix.ts'
import { capPlain, type Format, plain, render } from './output.ts'

export type FieldKind = 'string' | 'number' | 'integer' | 'boolean' | 'json'

/** One property of a request body, as a flag: `--<flag> <value>`. */
export interface BodyField {
  /** the property's name in the body */
  name: string
  /** the flag, without the dashes: the name in kebab-case */
  flag: string
  kind: FieldKind
  /** an array of scalars: the flag may repeat (`--commit a --commit b`) */
  repeatable: boolean
  /** the contract requires it (the CLI refuses a body without it when the operation has a `bodySchema`) */
  required: boolean
  /** a property with no type in the contract (`z.unknown()`): a value that is JSON for an object or array, else the text */
  untyped: boolean
}

/** A query parameter that is a bare flag: a boolean (`--live`, `--live false`) or an enum of one value (`--live` sends it). */
export interface QueryFlag {
  name: string
  /** a boolean also takes `true` and `false` after it; an enum of one value takes nothing */
  boolean: boolean
  /** what a bare flag sends: `true` for a boolean, the enum's value otherwise */
  value: string
}

/** What the contract says a query parameter may be: the values of an enum, or the bounds of a number or of a string's length. */
export interface QueryBound {
  name: string
  /** an enum's values: the only ones the server accepts */
  values?: readonly string[]
  /** a number rather than text: `--limit <n>` */
  numeric?: 'integer' | 'number'
  min?: number
  max?: number
  /** string length, in characters */
  minLength?: number
  maxLength?: number
}

/** One operation of the OpenAPI document as the generator writes it: `factory <group> <verb>`. */
export interface Operation {
  operationId: string
  command: readonly [string, string]
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** the OpenAPI path, `{name}` for a path parameter */
  path: string
  summary: string
  /** path parameters in order: the command's positional arguments */
  pathParams: readonly string[]
  /** query parameters: one `--<name> <value>` flag each */
  queryParams: readonly string[]
  /** the query parameters (a subset of `queryParams`) that are bare flags */
  queryFlags: readonly QueryFlag[]
  /** the query parameters (a subset of `queryParams`) with an enum or a bound in the contract: shown in `--help`, checked before the request is sent */
  queryBounds?: readonly QueryBound[]
  /** the query parameters (a subset of `queryParams`) that name an Issue: `12` is sent as `issue_12` */
  issueParams?: readonly string[]
  /** whether it takes a JSON body (`--body <json>` and one flag per property) */
  body: boolean
  /** the properties of the body object, one flag each */
  bodyFields: readonly BodyField[]
  /** body fields or query parameters (names) that follow the path parameters as positional arguments, in order: `x-cli.args` of the route */
  args: readonly string[]
  /** the contract schema of the request body: the source of the flags' help, `--schema` and the client-side validation */
  bodySchema?: z.ZodType
  /** the contract schema of every answer it declares, by status */
  responses: Readonly<Record<number, z.ZodType>>
  /** the caller classes the policy table lists for the route (every class for a public one): the source of `VERB_CALLERS` */
  callers?: readonly CallerClass[]
}

/**
 * A flag the contract does not know, mapped into a body field the contract does: each use stands for one value of that
 * repeatable string field (`--met "x"` is the line `met: x`). The values of the flags and of the field's own flag keep
 * the order they were given in on the command line.
 */
export interface ExtensionFlag {
  /** the flag, without the dashes */
  name: string
  /** the body field it feeds (a repeatable string property) */
  field: string
  /** the value one use of the flag adds to the field */
  value: (text: string) => string
  /** what `--help` says after `--<name> <text>` */
  help: string
}

/** What one command says beyond its generated contract (the table is `OPERATION_EXTENSIONS`). */
export interface OperationExtension {
  /** flags that feed a body field, which the contract has no flag for */
  flags?: readonly ExtensionFlag[]
  /** appended to `<command> --help --full` */
  help?: string
  /** the rule lines of `<command> --help`, at most three; without them a short `help` is shown whole, a long one not at all */
  rules?: readonly [string, string?, string?]
  /** string body fields whose flag names a file: its bytes are sent as base64, so the server never opens a path a caller names */
  fileFields?: readonly string[]
  /** the last positional, a query parameter, is words: it takes every one left, joined with a space, and must be given */
  words?: boolean
  /** flags (body or extension) whose empty value is left out, as if the flag had not been given */
  emptyLeftOut?: readonly string[]
  /** json body fields that must be an object, by name, with the hint a value that is not one gets */
  jsonObjectFields?: Readonly<Record<string, string>>
  /** json body fields that must be an array, by name, with its shape in words: the usage error states it */
  jsonArrayFields?: Readonly<Record<string, string>>
  /** a repeatable string field whose own flag mixes with the extension flags: each value of that flag must pass its check, else a usage error (the extension flags state the form, so a value that states none would be stored as a line of its own) */
  ownFlagStates?: Readonly<Record<string, (text: string) => boolean>>
  /** the command line that gets past a refusal (a usage error before anything is sent, or a failing answer); empty: none known */
  fix?: (context: FixContext) => string
  /** the hint of a failing answer, built from its message; empty: none. Used where no `statusHints` entry names the status */
  hint?: (context: FixContext) => string
  /** size limits the server's own check names but the route schema does not: checked after `bodySchema`, before anything is sent (exit 2) */
  limits?: z.ZodType
  /** string body fields whose lines over this many characters are split at spaces into lines that fit, before the limits are checked: a long line is wrapped, not refused */
  wrapLines?: Readonly<Record<string, number>>
  /** what a body field that the contract refuses is for, by name: appended to the usage error that names it */
  fieldHints?: Readonly<Record<string, string>>
  /** the hint of a failing answer, by status; wins over the default */
  statusHints?: Readonly<Record<number, string>>
  /** body flags with a second name: `{ why: 'reason' }` takes `--why` as `--reason`; giving both with different values is a usage error */
  flagAliases?: Readonly<Record<string, string>>
  /** query parameters the command sends when the caller typed none: the route's own default stays for every other caller */
  queryDefaults?: Readonly<Record<string, string>>
  /** the plain rendering of a 2xx answer, instead of the generic `key<TAB>value` lines; empty prints nothing */
  plain?: (data: unknown, flags: Invocation['flags']) => string
  /** `--full` is taken without `--help` too: the plain rendering then says more */
  full?: boolean
  /** what narrows the answer, after "narrow with" in the line that ends plain output cut at 8 KB (`--all` prints it in full) */
  narrow?: string
  /** the last line of plain output, appended after the cut so a long answer keeps it; empty adds none */
  foot?: (data: unknown) => string
  /** a line on stderr after a 2xx answer, or in the key `notices` of JSON that was asked for; empty says nothing */
  notice?: (data: unknown, call: NoticeCall) => string
}

/** The call an answer's notice is about, for the command line its fix gives. */
export interface NoticeCall {
  /** the typed flags that have a value, in order */
  order: readonly { flag: string; value: string }[]
  format: 'json' | 'plain'
  all: boolean
}

/** What a refusal knows when its fix is built. */
export interface FixContext {
  op: Operation
  invocation: Invocation
  env: Readonly<Record<string, string | undefined>>
  /** the status of a failing answer; absent for a refusal before anything was sent */
  status?: number
  message: string
}

export const extensionOf = (op: Operation): OperationExtension | undefined => OPERATION_EXTENSIONS[op.operationId]

const BIN = 'factory'

/**
 * Operations whose server side waits on git, agw or a running pass for up to the server's idle timeout (255 s,
 * apps/server/src/main.ts). The transport's default (10 s, 30 s for a read) would report "unreachable" while the server finishes and
 * records the call; these wait a little longer than the server does, so the server's answer is the one that comes back.
 * `read retro` is a slow read (87 s measured): the server counts a week and asks GitHub for its CI times.
 */
export const LONG_OPERATION_TIMEOUT_MS = 300_000
const LONG_OPERATIONS: ReadonlySet<string> = new Set([
  'issue.ship',
  'loop.run',
  'project.sync',
  'plan.pass',
  'read.packet',
  'read.retro',
])

/** `health get` is how a monitor and `make verify` learn that the server hangs: it gives up sooner than any other read. */
const HEALTH_TIMEOUT_MS = 10_000

export const timeoutOf = (op: Operation): number | undefined => {
  if (op.operationId === 'health.get') return HEALTH_TIMEOUT_MS
  return LONG_OPERATIONS.has(op.operationId) ? LONG_OPERATION_TIMEOUT_MS : undefined
}

export interface Io {
  env: Record<string, string | undefined>
  out(text: string): void
  err(text: string): void
  /** the lines of a call that asked for JSON, set by `run`: a wait or a notice goes here and not to `err` (`held.ts`) */
  held?: HeldLines
  /** the whole of stdin: the value `-` of a string or json flag */
  stdin(): Promise<string>
  /** a file as UTF-8 text: the value `@path` of a string or json flag; rejects when it cannot be read */
  readFile(path: string): Promise<string>
  /** a file as its bytes in base64, for a `fileFields` flag; rejects when it cannot be read */
  readBase64?(path: string): Promise<string>
  /** the caller's working directory, with symlinks resolved; absent or undefined: not known */
  cwd?(): string | undefined
  /** the running executable's path, read by the version verb; absent or undefined: process.execPath */
  execPath?(): string | undefined
}

export type FlagValue = string | boolean | string[] | undefined

export interface Invocation {
  args: readonly string[]
  flags: Readonly<Record<string, FlagValue>>
  /** every flag given with its text, in command-line order: what keeps two repeatable flags of one field in order */
  order?: readonly { flag: string; value: string }[]
  format: Format
}

const commandOf = (op: Operation) => `${op.command[0]} ${op.command[1]}`

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** What a flag or positional is called in a message: `--text`, or `<text>` for a positional argument. */
type Label = string

function scalarOf(op: Operation, field: BodyField, label: Label, text: string): unknown {
  const bad = (what: string) => usage(`${commandOf(op)}: ${label} must be ${what}, got: ${text}`)
  switch (field.kind) {
    case 'string':
      return text
    case 'number':
    case 'integer': {
      const n = Number(text)
      if (text.trim() === '' || !Number.isFinite(n)) throw bad('a number')
      if (field.kind === 'integer' && !Number.isInteger(n)) throw bad('an integer')
      return n
    }
    case 'boolean':
      if (text === 'true' || text === 'false') return text === 'true'
      throw bad('true or false')
    case 'json': {
      const objectHint = extensionOf(op)?.jsonObjectFields?.[field.name]
      const arrayShape = extensionOf(op)?.jsonArrayFields?.[field.name]
      const arrayHint = arrayShape === undefined ? undefined : `${label} is ${arrayShape}`
      try {
        const value: unknown = JSON.parse(text)
        if (arrayShape !== undefined && !Array.isArray(value)) {
          const got = value === null ? 'null' : typeof value
          throw usage(`${commandOf(op)}: ${label} must be ${arrayShape}, got ${got}`, arrayHint)
        }
        if (objectHint !== undefined && !isObject(value)) {
          const got = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
          throw usage(`${commandOf(op)}: ${label} must be a JSON object, got ${got}`, objectHint)
        }
        // An untyped property keeps plain text as text (`--title 123` is "123"); only an object or array is JSON.
        return field.untyped && !(isObject(value) || Array.isArray(value)) ? text : value
      } catch (error) {
        if (error instanceof FactoryError) throw error
        if (field.untyped) return text
        throw usage(
          `${commandOf(op)}: ${label} is not JSON${arrayShape === undefined ? '' : `; it must be ${arrayShape}`}`,
          objectHint ?? arrayHint,
        )
      }
    }
  }
}

/**
 * The text of a string or json value: `-` is the whole of stdin, `@path` that file, `@@text` the literal `@text`. Any
 * other kind (a number, a boolean) is the text as given.
 */
async function sourceOf(
  op: Operation,
  field: Pick<BodyField, 'kind'>,
  label: Label,
  text: string,
  io: Io,
): Promise<string> {
  if (field.kind !== 'string' && field.kind !== 'json') return text
  if (text === '-') return io.stdin()
  if (text.startsWith('@@')) return text.slice(1)
  if (!text.startsWith('@')) return text
  const path = text.slice(1)
  try {
    return await io.readFile(path)
  } catch {
    throw usage(`${commandOf(op)}: ${label}: cannot read ${path}`)
  }
}

/** The body value of a flag; undefined when every value was empty and the flag leaves an empty one out. */
async function fieldValue(op: Operation, field: BodyField, label: Label, given: FlagValue, io: Io): Promise<unknown> {
  const texts = Array.isArray(given) ? given : [given]
  const leftOut = extensionOf(op)?.emptyLeftOut?.includes(field.flag) === true
  const values: unknown[] = []
  for (const text of texts) {
    const raw = typeof text === 'string' ? text : String(text)
    const sourced = await sourceOf(op, field, label, raw, io)
    if (leftOut && sourced.trim() === '') continue
    values.push(scalarOf(op, field, label, sourced))
  }
  if (leftOut && values.length === 0) return undefined
  return field.repeatable ? values : values[values.length - 1]
}

/** The bytes of the file a `fileFields` flag names, in base64. */
async function fileBytes(op: Operation, label: Label, given: FlagValue, io: Io): Promise<string> {
  const path = String(Array.isArray(given) ? given.at(-1) : given)
  try {
    if (!io.readBase64) throw new Error('no file reader')
    return await io.readBase64(path)
  } catch {
    throw usage(`${commandOf(op)}: ${label}: cannot read ${path}`)
  }
}

/** Refuses a value the contract's enum or bounds refuse, naming what is allowed: exit 2, nothing sent. */
function checkQueryBound(op: Operation, bound: QueryBound, text: string): void {
  const flag = `--${bound.name}`
  const bad = (what: string) => usage(`${commandOf(op)}: ${flag} must be ${what}, got: ${text}`)
  if (bound.values && !bound.values.includes(text)) throw bad(`one of ${bound.values.join(', ')}`)
  if (bound.numeric) {
    const n = Number(text)
    const kind = bound.numeric === 'integer' ? 'an integer' : 'a number'
    const range = boundWords(bound.min, bound.max)
    if (text.trim() === '' || !Number.isFinite(n) || (bound.numeric === 'integer' && !Number.isInteger(n))) {
      throw bad(`${kind}${range ? ` ${range}` : ''}`)
    }
    if ((bound.min !== undefined && n < bound.min) || (bound.max !== undefined && n > bound.max)) {
      throw bad(`${kind} ${range}`)
    }
  }
  if (
    (bound.minLength !== undefined && text.length < bound.minLength) ||
    (bound.maxLength !== undefined && text.length > bound.maxLength)
  ) {
    throw bad(`text of ${boundWords(bound.minLength, bound.maxLength, 'characters')}`)
  }
}

/** `from 1 to 500`, `at least 1`, `at most 500`; empty when neither bound is set. With a unit: `1-200 characters`. */
export function boundWords(min: number | undefined, max: number | undefined, unit?: string): string {
  if (min === undefined && max === undefined) return ''
  if (unit) {
    const counted = (n: number) => `${n} ${n === 1 ? unit.replace(/s$/, '') : unit}`
    if (min !== undefined && max !== undefined) return `${min}-${max} ${unit}`
    return min !== undefined ? `at least ${counted(min)}` : `at most ${counted(max ?? 0)}`
  }
  if (min !== undefined && max !== undefined) return `from ${min} to ${max}`
  return min !== undefined ? `of at least ${min}` : `of at most ${max}`
}

const queryValue = (op: Operation, flag: QueryFlag, text: string): string => {
  const allowed = flag.boolean ? ['true', 'false'] : [flag.value]
  if (allowed.includes(text)) return text
  throw usage(`${commandOf(op)}: --${flag.name} takes ${allowed.map((a) => `"${a}"`).join(' or ')}, got: ${text}`)
}

/**
 * The values of the body fields that extension flags feed: the field's own flag and the extension flags together, in the
 * order given (declaration order where the invocation carries none). Empty when no extension flag was used.
 */
async function extensionFields(op: Operation, invocation: Invocation, io: Io): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {}
  const flags = extensionOf(op)?.flags ?? []
  for (const fieldName of new Set(flags.map((flag) => flag.field))) {
    const field = op.bodyFields.find((f) => f.name === fieldName)
    if (field?.kind !== 'string' || !field.repeatable) {
      throw new FactoryError('general', `${commandOf(op)}: ${fieldName} is not a repeatable string body property`)
    }
    const mine = flags.filter((flag) => flag.field === fieldName)
    const uses = (name: string): string[] => {
      const given = invocation.flags[name]
      return Array.isArray(given) ? given : typeof given === 'string' ? [given] : []
    }
    if (!mine.some((flag) => uses(flag.name).length > 0)) continue
    const known = new Set([field.flag, ...mine.map((flag) => flag.name)])
    const ordered = invocation.order?.filter((one) => known.has(one.flag)) ?? [
      ...uses(field.flag).map((value) => ({ flag: field.flag, value })),
      ...mine.flatMap((flag) => uses(flag.name).map((value) => ({ flag: flag.name, value }))),
    ]
    const values: string[] = []
    for (const { flag, value } of ordered) {
      const label = `--${flag}`
      const text = await sourceOf(op, field, label, value, io)
      if (text.trim() === '') {
        if (extensionOf(op)?.emptyLeftOut?.includes(flag)) continue
        throw usage(`${commandOf(op)}: ${label} needs the line's text`)
      }
      const states = extensionOf(op)?.ownFlagStates?.[fieldName]
      if (flag === field.flag && states && !states(text))
        throw usage(
          `${commandOf(op)}: --${field.flag} "${text.slice(0, 80)}" states neither met nor not met: beside --met or --not-met each acceptance line is one of those flags; drop this one`,
        )
      values.push(mine.find((one) => one.name === flag)?.value(text) ?? text)
    }
    if (values.length > 0) out[fieldName] = values
  }
  return out
}

async function request(op: Operation, invocation: Invocation, ioOf: Io) {
  const want = op.pathParams.length + op.args.length
  // a query parameter given as a positional may be left out
  const optional = op.args.filter((name) => op.queryParams.includes(name)).length
  // a verb whose last positional is words takes every one left (`artifact search two words`), and needs one
  const words = extensionOf(op)?.words === true ? op.args.at(-1) : undefined
  const missing =
    invocation.args.length < want - optional ||
    (words !== undefined && invocation.args.length < want && invocation.flags[words] === undefined)
  if (missing || (words === undefined && invocation.args.length > want)) {
    const names = [
      ...op.pathParams.map((name) => `<${name}>`),
      ...op.args.map((name) => (op.queryParams.includes(name) && name !== words ? `[${name}]` : `<${name}>`)),
    ].join(' ')
    throw usage(`usage: ${commandOf(op)}${names ? ` ${names}` : ''}`)
  }
  let path = op.path
  op.pathParams.forEach((name, i) => {
    path = path.replace(`{${name}}`, encodeURIComponent(invocation.args[i] ?? ''))
  })
  const query: Record<string, string> = {}
  for (const name of op.queryParams) {
    const positional = op.args.indexOf(name)
    if (
      positional !== -1 &&
      invocation.args[op.pathParams.length + positional] !== undefined &&
      invocation.flags[name] !== undefined
    )
      throw usage(`${commandOf(op)}: ${name} is the positional [${name}], not a flag too`)
    const at = op.pathParams.length + positional
    const given =
      positional === -1 || invocation.args[at] === undefined
        ? undefined
        : name === words
          ? invocation.args.slice(at).join(' ')
          : invocation.args[at]
    const value = invocation.flags[name] ?? given ?? extensionOf(op)?.queryDefaults?.[name]
    if (typeof value !== 'string') continue
    const bare = op.queryFlags.find((flag) => flag.name === name)
    const bound = op.queryBounds?.find((b) => b.name === name)
    if (bound) checkQueryBound(op, bound, value)
    query[name] = bare ? queryValue(op, bare, value) : op.issueParams?.includes(name) ? issueIdOf(value) : value
  }
  const raw = invocation.flags.body
  if (raw !== undefined && !op.body) throw usage(`${commandOf(op)} takes no --body`)
  // One read of stdin serves every `-` of the invocation.
  let stdinText: Promise<string> | undefined
  const io: Io = {
    ...ioOf,
    stdin: () => {
      stdinText ??= ioOf.stdin()
      return stdinText
    },
  }
  let body: unknown
  if (typeof raw === 'string') {
    // `--body` takes its text like every string flag: `-` is stdin, `@path` a file, `@@text` a literal `@text`.
    const text = await sourceOf(op, { kind: 'string' }, '--body', raw, io)
    try {
      body = JSON.parse(text)
    } catch {
      throw usage('--body is not JSON')
    }
  }
  const entries: [BodyField, Label, FlagValue][] = []
  op.args.forEach((name, i) => {
    if (op.queryParams.includes(name)) return
    const field = op.bodyFields.find((f) => f.name === name)
    if (!field) throw new FactoryError('general', `${commandOf(op)}: positional ${name} is not a body property`)
    if (invocation.flags[field.flag] !== undefined) {
      throw usage(`${commandOf(op)}: ${name} is the positional <${name}>, not a flag`)
    }
    entries.push([field, `<${name}>`, invocation.args[op.pathParams.length + i]])
  })
  const aliases = Object.entries(extensionOf(op)?.flagAliases ?? {})
  for (const field of op.bodyFields) {
    const main = invocation.flags[field.flag]
    const alias = aliases.find(([, flag]) => flag === field.flag)?.[0]
    const second = alias === undefined ? undefined : invocation.flags[alias]
    if (main !== undefined && second !== undefined && main !== second)
      throw usage(`${commandOf(op)}: --${field.flag} and --${alias} are one flag: give one`)
    if (main !== undefined) entries.push([field, `--${field.flag}`, main])
    else if (second !== undefined) entries.push([field, `--${alias}`, second])
  }
  const extended = await extensionFields(op, invocation, io)
  if (entries.length || Object.keys(extended).length) {
    if (body !== undefined && !isObject(body))
      throw usage(`${commandOf(op)}: --body must be a JSON object to take flags`)
    const fields: Record<string, unknown> = {}
    for (const [field, label, given] of entries) {
      const value = extensionOf(op)?.fileFields?.includes(field.name)
        ? await fileBytes(op, label, given, io)
        : await fieldValue(op, field, label, given, io)
      if (value !== undefined) fields[field.name] = value
    }
    Object.assign(fields, extended)
    // The flags and positionals win over the keys of --body.
    body = { ...(isObject(body) ? body : {}), ...fields }
  }
  if (op.body && body === undefined) body = {}
  // A planning session holds with the terminal it runs in, which herdr-core names in its environment.
  if (op.operationId === 'mark.hold' && isObject(body) && body.terminal === undefined && io.env.HC_TERMINAL_ID) {
    body = { ...body, terminal: io.env.HC_TERMINAL_ID }
  }
  // A lead's follow-up signal says whose it is: the server never amends the filer's own Issue with it.
  const lead = /^lead-([1-9][0-9]*)-([1-9][0-9]*)$/.exec(io.env.FACTORY_SESSION ?? '')
  if (op.operationId === 'signal.file' && lead && isObject(body) && body.filer === undefined) {
    body = { ...body, filer: `issue_${lead[1]}` }
  }
  // A lead's signal without --from is its repo's: the main checkout of the working directory names it (an explicit --from wins).
  if (op.operationId === 'signal.file' && lead && isObject(body) && body.from === undefined) {
    const cwd = io.cwd?.()
    const repo = cwd ? repoNameOfCheckout(cwd) : null
    if (repo) {
      body = { ...body, from: `agent:${repo}` }
      const given = (invocation.order ?? []).flatMap((one) => [`--${one.flag}`, one.value])
      sayNotice(
        io,
        `${noticeLine({
          kind: 'correction',
          message: `signal file without --from: read as --from agent:${repo}, the repo of this checkout`,
          fix: commandLine(BIN, ['signal', 'file', '--from', `agent:${repo}`, ...given]),
        })}\n`,
      )
    }
  }
  // A lead lists the marks of its own Issue.
  if (op.operationId === 'mark.list' && lead && query.issue === undefined) query.issue = `issue_${lead[1]}`
  // A lead's attempt is its session's: the name says which, so a lead need not repeat it with --attempt (a flag wins).
  if (lead && isObject(body) && body.attempt === undefined && op.bodyFields.some((f) => f.name === 'attempt')) {
    body = { ...body, attempt: Number(lead[2]) }
  }
  // A lead's door route, its Errand close or request, or its change to the machine, is its own Issue's: the session says which, so a lead need not repeat it with --issue.
  if (
    (op.operationId === 'door.route-set' ||
      op.operationId === 'door.route-remove' ||
      op.operationId === 'errand.done' ||
      op.operationId === 'errand.return' ||
      op.operationId === 'errand.request' ||
      op.operationId === 'change.add') &&
    lead &&
    isObject(body) &&
    body.issue === undefined
  ) {
    body = { ...body, issue: `issue_${lead[1]}` }
  }
  // The contract's own limits, checked before anything is sent: Issue ids are normalised, then every issue is named.
  if (op.body) {
    body = wrapBody(op, normalizeBody(op, body))
    validateBody(op, body)
    const dropped = unknownBodyKeys(op, body)
    if (dropped.length) {
      const flags = dropped
        .filter((key) => extensionOf(op)?.flags?.some((flag) => flag.name === key))
        .map((key) => `--${key}`)
      const one = dropped.length === 1
      sayNotice(
        io,
        `${noticeLine({
          kind: 'correction',
          message: `${commandOf(op)}: ${dropped.map((key) => `"${key}"`).join(', ')} ${one ? 'is not a body key' : 'are not body keys'} of this command, so nothing is stored for ${one ? 'it' : 'them'}${flags.length ? `; ${flags.join(', ')} ${flags.length === 1 ? 'is' : 'are'} the flag form` : ''}`,
          fix: '',
        })}\n`,
      )
    }
    body = namedBody(op, body)
  }
  return { path, query, body }
}

/**
 * Who calls, as every write says it: the Claude Code session whose shell runs the command, else the lead's key, and the
 * working directory's base name. The home directory is left out: its base name is the user's.
 */
function callerHeaders(io: Io, flags: Invocation['flags']): Record<string, string> {
  const memo = io.env.FACTORY_MEMO || undefined
  const sentences = typeof flags.sentences === 'string' ? flags.sentences : undefined
  if (sentences !== undefined && !SENTENCE_RANGE.test(sentences))
    throw usage(`--sentences takes a number or a range like 3-5, got: ${sentences}`)
  if (sentences !== undefined && !memo)
    sayNotice(
      io,
      `${noticeLine({ kind: 'correction', message: 'no word of his: --sentences names no memo without FACTORY_MEMO', fix: '' })}\n`,
    )
  const cwd = io.cwd?.()
  const value = filerHeader({
    session: io.env.CLAUDE_CODE_SESSION_ID || io.env.FACTORY_SESSION,
    folder: cwd && cwd !== io.env.HOME ? basename(cwd) : undefined,
    // the owner's message the agent of a chat acts on; what is no whole number is dropped
    message: io.env.FACTORY_MESSAGE ? Number(io.env.FACTORY_MESSAGE) : undefined,
    memo,
    sentences,
  })
  return value ? { [FILER_HEADER]: value } : {}
}

/**
 * Runs one generated command. Data goes to stdout for a 2xx only and must parse with the contract's schema for its
 * status, else exit 9. Every other answer is a failure: one JSON error line on stderr (the body's `code` and `error`,
 * `details` = `{status, ...body.details}`) and the exit code of its status.
 */
export async function runOperation(op: Operation, invocation: Invocation, io: Io): Promise<void> {
  const endpoint = endpointOf(io.env)
  const sent = await request(op, invocation, io).catch((error: unknown) => {
    if (!(error instanceof FactoryError) || error.kind !== 'usage') throw error
    const context = { op, invocation, env: io.env, message: error.message }
    throw error.withFix(extensionOf(op)?.fix?.(context) || `${BIN} ${commandOf(op)} --help`)
  })
  const { path, query, body } = sent
  // `GET /health` is open: it never waits for a token to be resolved.
  const credential: Credential =
    op.operationId === 'health.get' ? { token: tokenFromEnv(io.env) } : await credentialOf(io.env)
  const answer = await sendPatient(
    {
      ...endpoint,
      method: op.method,
      path,
      query,
      body,
      ...(op.method === 'GET' ? {} : { headers: callerHeaders(io, invocation.flags) }),
      token: credential.token,
      timeoutMs: timeoutOf(op),
      replayable: replayableOf(op.operationId, body),
      // whose word a write carries, or why none
      readHeader: WORD_HEADER,
    },
    // `health get` is what monitors and `make verify` read to learn the server is down: it never waits.
    op.operationId === 'health.get' ? { limitMs: () => 0 } : restartPatience(io.env, (text) => sayInPassing(io, text)),
  )
  if (!answer.reached) {
    throw new FactoryError('network', `server unreachable at ${endpointName(endpoint)}: ${answer.reason}`, {
      hint: 'is the server up? make verify checks the deployment; factory version works offline',
    })
  }
  // whose word the write carries, or why none (`x-factory-word`)
  if (answer.header) sayNotice(io, `${noticeLine({ kind: 'correction', message: answer.header, fix: '' })}\n`)
  const schema = op.responses[answer.status]
  const parsed = schema?.safeParse(answer.json)
  if (answer.status >= 200 && answer.status < 300) {
    if (!parsed?.success) {
      const detail = parsed ? (parsed.error.issues[0]?.message ?? 'unparseable body') : `undeclared ${answer.status}`
      throw new FactoryError('contract_mismatch', `${path} did not answer the shape this CLI expects: ${detail}`, {
        hint: 'the server and the CLI are from different releases',
      })
    }
    const written = extensionOf(op)?.plain?.(parsed.data, invocation.flags) ?? plain(parsed.data)
    const capped =
      invocation.format === 'plain' && invocation.flags.all !== true
        ? capPlain(written, { narrow: extensionOf(op)?.narrow })
        : written
    const foot = invocation.format === 'plain' ? (extensionOf(op)?.foot?.(parsed.data) ?? '') : ''
    const text = [capped, foot].filter((part) => part !== '').join('\n')
    const print = () => {
      if (invocation.format === 'plain' && text === '') return
      io.out(render(invocation.format, io.held ? io.held.into(parsed.data) : parsed.data, text))
    }
    // A held notice is part of the printed object, so it is said first; on stderr it follows the answer.
    if (!io.held) print()
    const notice = extensionOf(op)?.notice?.(parsed.data, {
      order: invocation.order ?? [],
      format: invocation.format,
      all: invocation.flags.all === true,
    })
    if (notice) sayNotice(io, `${notice}\n`)
    // `--all` lifts the plain cap and nothing else: a list that keeps its own `--state all` is told so.
    const stateAll = op.queryBounds?.some((bound) => bound.name === 'state' && bound.values?.includes('all'))
    if (invocation.flags.all === true && stateAll && invocation.flags.state === undefined) {
      const given = (invocation.order ?? []).flatMap((one) => [`--${one.flag}`, one.value])
      sayNotice(
        io,
        `${noticeLine({
          kind: 'correction',
          message: `--all lifts the plain cap only: this list holds the open Issues; --state all lists every state`,
          fix: commandLine(BIN, [...op.command, ...given, '--state', 'all', '--all']),
        })}\n`,
      )
    }
    if (io.held) print()
    return
  }
  const kind = kindForStatus(answer.status)
  // The one failure that also puts data on stdout: `health get` on a 503 prints its Health body, because the Uptime
  // pusher and verify.sh read stdout; the error line below goes to stderr like every other failure.
  if (schema === Health && parsed?.success) {
    io.out(render(invocation.format, parsed.data, plain(parsed.data)))
    throw new FactoryError(kind, `${path} answered ${answer.status}`, { details: { status: answer.status } })
  }
  const error = ErrorBody.safeParse(answer.json)
  // a status hint that asks for a token says nothing true over the socket
  const hint =
    (answer.status === 401 && endpoint.unix ? authHint(credential.failure) : undefined) ??
    extensionOf(op)?.statusHints?.[answer.status] ??
    (answer.status === 401 ? authHint(credential.failure) : undefined) ??
    (error.success
      ? extensionOf(op)?.hint?.({ op, invocation, env: io.env, status: answer.status, message: error.data.error })
      : undefined)
  // a refusal its operation has no fix for names the verb's help: the shape of the command is the next thing to read
  const ownFix =
    extensionOf(op)?.fix?.({
      op,
      invocation,
      env: io.env,
      status: answer.status,
      message: error.success ? error.data.error : '',
    }) ?? ''
  const helpFix = error.success && error.data.code === 'invalid_request' ? `${BIN} ${commandOf(op)} --help` : ''
  throw new FactoryError(
    kind,
    error.success ? error.data.error : `HTTP ${answer.status}${answer.text ? `: ${answer.text.slice(0, 200)}` : ''}`,
    {
      code: error.success ? error.data.code : null,
      ...(hint ? { hint } : {}),
      fix: ownFix || helpFix,
      details: { status: answer.status, ...(error.success ? error.data.details : {}) },
    },
  )
}
