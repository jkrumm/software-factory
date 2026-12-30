import { whenWords } from '@software-factory/contract'
import { sendPatient } from '@software-factory/client'
import { parseArgs } from 'node:util'
import * as z from 'zod'
import { authHint, type Credential, credentialOf } from './credentials.ts'
import { endpointName, endpointOf } from './endpoint.ts'
import { EXIT, FactoryError, usage } from './exit.ts'
import { sayInPassing } from './held.ts'
import { type Io, LONG_OPERATION_TIMEOUT_MS } from './operation.ts'
import { type Format, render } from './output.ts'
import { restartPatience } from './restart-wait.ts'

/** The seven departure lines, in the order the T-7 list reads them. */
const AWAY_LINES = ['logins', 'signed', 'gates', 'drains', 'supply', 'switch', 'drill'] as const
export type AwayLine = (typeof AWAY_LINES)[number]

/** A line is needed while it still asks for something, done when it does not, unreadable when its reads failed. */
type AwayState = 'needed' | 'done' | 'unreadable'

export interface AwayLineResult {
  line: AwayLine
  state: AwayState
  why: string
  /** the command that does it; empty when done */
  command: string
}

/** One read of the factory: GET `path` with `query`, the parsed body; throws a message when it cannot be read. */
type AwayRead = (path: string, query?: Record<string, string>) => Promise<unknown>

export interface AwayCheckContext {
  read: AwayRead
  /** a file as UTF-8 text; rejects when it cannot be read (the weekly drill's jobrun state file) */
  readFile: (path: string) => Promise<string>
  now: Date
  /** the dates of the flags; each defaults to the away record, else (leave) now and (until) leave plus the supply window */
  leave?: Date
  until?: Date
  /** the owner's home, for the drill's state file */
  home: string
}

/** The days of work the plans must hold at leave: this plan's choice, the third week is carried by the self-filed floor. */
const SUPPLY_DAYS = 14
/** The window of the shipped-per-day pace. */
const SUPPLY_PACE_DAYS = 7
/** How long before the leave a login must still hold after he is back. */
const LOGIN_MARGIN_DAYS = 7
/** An Errand of need secret or approval older than this is one he has not answered: it must be settled before he goes. */
const SIGNED_AGE_HOURS = 24
/** The weekly drill must have passed this long before leave at the latest. */
const DRILL_FRESH_HOURS = 36
/** The titles of the cases, as scripts/gameday/drill.sh prints them; the test holds the two lists equal. */
export const DRILL_CASES = ['killed server', 'hung pass', 'lost program', 'deploy killed half way', 'rollback'] as const
/** The drill's jobrun state file, under the home. */
const DRILL_STATE = '.local/state/jobs/com.jkrumm.software-factory-drill.json'
const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000

const day = (date: Date): string => date.toISOString().slice(0, 10)
const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`

const AwayRecord = z.object({
  from: z.string(),
  until: z.string(),
  reach: z.string(),
  workRepos: z.string(),
  creditCapUsd: z.number().nullable(),
  endedAt: z.string().nullable(),
})
const AwayAnswer = z.object({ state: z.string().nullable(), record: AwayRecord.nullable() })
/** Narrow on purpose: each read parses the few fields its line judges, so a field the server adds never turns a line unreadable. The live run of `all` is what catches a renamed one. */
const AccountsAnswer = z.object({
  health: z
    .object({
      rows: z.array(
        z.object({
          machine: z.string(),
          id: z.string(),
          check: z.string(),
          detail: z.string().optional(),
          fix: z.string().nullable().optional(),
          ends_at: z.string().optional(),
        }),
      ),
    })
    .nullable(),
})
const ErrandsAnswer = z.object({
  errands: z.array(z.object({ id: z.string(), need: z.string().nullable(), raisedAt: z.string() })),
})
const DecisionsAnswer = z.object({
  decisions: z.array(z.object({ id: z.string(), class: z.string().nullable() })),
})
const NeedsAnswer = z.object({
  items: z.array(z.object({ kind: z.string(), id: z.string(), summary: z.string().optional() })),
})
const QueueSwitch = z.object({ state: z.string(), reason: z.string().nullable(), lapsed: z.boolean().optional() })
const QueueAnswer = z.object({
  switches: z.object({ queue: QueueSwitch.nullable(), projects: z.record(z.string(), QueueSwitch) }),
})
const ProjectsAnswer = z.object({
  projects: z.array(
    z.object({ name: z.string(), plan: z.object({ rows: z.array(z.object({ state: z.string() })) }).nullable() }),
  ),
})
/** `window` is the span the server counted: it starts at the counting epoch when that lies inside the asked days (`days` is that span rounded up, so the pace divides by the span itself). */
const CapacityLoopAnswer = z.object({
  window: z.object({ from: z.string(), to: z.string() }),
  throughput: z.object({ total: z.number() }),
})
/** What jobrun writes for a job (`rc`, `last_ok` and the `tail` of its output, as in the weekly drill's own state file). */
const DrillState = z.object({
  rc: z.number().nullable(),
  last_ok: z.string().nullable(),
  tail: z.array(z.string()).default([]),
})

/** The read `path` parsed by `schema`; a body of another shape is a line that cannot be read, saying which read. */
async function readAs<T extends z.ZodType>(
  context: AwayCheckContext,
  schema: T,
  path: string,
  query?: Record<string, string>,
): Promise<z.infer<T>> {
  const body = await context.read(path, query)
  const parsed = schema.safeParse(body)
  if (!parsed.success)
    throw new Error(
      `${path} did not answer the shape this check reads: ${parsed.error.issues[0]?.message ?? 'unparseable'}`,
    )
  return parsed.data
}

const time = (text: string, what: string): Date => {
  const date = new Date(text)
  if (Number.isNaN(date.getTime())) throw new Error(`${what} is not a time: ${text}`)
  return date
}

/** The absence is over: the end mark is on it, or its until has passed. */
const hasEnded = (record: z.infer<typeof AwayRecord>, now: Date): boolean =>
  record.endedAt !== null || time(record.until, "the away record's until") <= now

/**
 * The dates the lines judge against: a flag, else the away record unless that absence has ended, else now (leave) and the
 * supply window after it (until). The record is read only when a flag is missing.
 */
async function datesOf(context: AwayCheckContext): Promise<{ leave: Date; until: Date }> {
  const stored = context.leave && context.until ? null : (await readAs(context, AwayAnswer, '/v1/away')).record
  const record = stored && !hasEnded(stored, context.now) ? stored : null
  const leave = context.leave ?? (record ? time(record.from, "the away record's from") : context.now)
  const until =
    context.until ??
    (record ? time(record.until, "the away record's until") : new Date(leave.getTime() + SUPPLY_DAYS * DAY_MS))
  return { leave, until }
}

const needed = (line: AwayLine, why: string, command: string): AwayLineResult => ({
  line,
  state: 'needed',
  why,
  command,
})
const done = (line: AwayLine, why: string): AwayLineResult => ({ line, state: 'done', why, command: '' })

/** Every login of the mini ends at least seven days after he is back. */
async function logins(context: AwayCheckContext): Promise<AwayLineResult> {
  const { until } = await datesOf(context)
  const { health } = await readAs(context, AccountsAnswer, '/v1/accounts')
  if (!health) throw new Error('/v1/accounts has no login health yet: the package has not read it')
  const rows = health.rows.filter((row) => row.machine === 'mini' && row.check === 'login')
  if (!rows.length) throw new Error('/v1/accounts holds no login row of the mini')
  const floor = new Date(until.getTime() + LOGIN_MARGIN_DAYS * DAY_MS)
  const short = rows.filter((row) => !row.ends_at || time(row.ends_at, `the end of ${row.id}`) < floor)
  if (!short.length) return done('logins', `${plural(rows.length, 'mini login')} end after ${day(floor)}`)
  const why = short
    .map((row) => `${row.id} ${row.ends_at ? `ends ${day(new Date(row.ends_at))}` : (row.detail ?? 'has no end read')}`)
    .join(', ')
  return needed(
    'logins',
    `${why}; each must end on ${day(floor)} or later`,
    short.map((row) => row.fix ?? `claude-relogin ${row.id} --machine mini`).join(' && '),
  )
}

/** No Errand of need secret or approval has waited for him more than a day. */
async function signed(context: AwayCheckContext): Promise<AwayLineResult> {
  const { errands } = await readAs(context, ErrandsAnswer, '/v1/errands', { open: 'yes', limit: '500' })
  const cutoff = context.now.getTime() - SIGNED_AGE_HOURS * HOUR_MS
  const old = errands.filter(
    (e) => (e.need === 'secret' || e.need === 'approval') && time(e.raisedAt, `${e.id}'s raisedAt`).getTime() < cutoff,
  )
  if (!old.length) return done('signed', `no open secret or approval Errand is older than ${SIGNED_AGE_HOURS} hours`)
  const names = old.map((e) => `${e.id} (${e.need})`).join(', ')
  return needed(
    'signed',
    `${plural(old.length, 'open Errand')} older than ${SIGNED_AGE_HOURS} hours: ${names}`,
    'factory errand list --open yes',
  )
}

/** No question of his waits, and no gate Spec. */
async function gates(context: AwayCheckContext): Promise<AwayLineResult> {
  const [{ decisions }, { items }] = await Promise.all([
    readAs(context, DecisionsAnswer, '/v1/decisions', { status: 'open', limit: '500' }),
    readAs(context, NeedsAnswer, '/v1/needs'),
  ])
  const waiting = items.filter(
    (i) => i.kind === 'gate' || (i.kind === 'review' && /An owner gate/.test(i.summary ?? '')),
  )
  if (!decisions.length && !waiting.length) return done('gates', 'no open Decision and no gate waits for him')
  const parts = [
    ...(decisions.length
      ? [
          `${plural(decisions.length, 'open Decision')} (${decisions.map((d) => `${d.id} ${d.class ?? 'no class'}`).join(', ')})`,
        ]
      : []),
    ...(waiting.length
      ? [`${plural(waiting.length, 'gate')} waiting for him (${waiting.map((i) => i.id).join(', ')})`]
      : []),
  ]
  return needed('gates', parts.join('; '), 'factory read needs --format plain')
}

/** Every drain says why: a bare one is a switch nobody remembers. The away's own drains carry their reason. */
async function drains(context: AwayCheckContext): Promise<AwayLineResult> {
  const { switches } = await readAs(context, QueueAnswer, '/queue')
  const scopes = [
    ...(switches.queue ? [{ scope: 'queue', ...switches.queue }] : []),
    ...Object.entries(switches.projects).map(([scope, value]) => ({ scope, ...value })),
  ]
  const bare = scopes.filter((s) => s.state === 'drain' && s.lapsed !== true && !s.reason?.trim())
  if (!bare.length) return done('drains', 'every drain has a reason')
  const names = bare.map((s) => s.scope)
  const first = bare[0]?.scope
  const flag = first === 'queue' ? '' : ` --project ${first}`
  return needed(
    'drains',
    `${plural(bare.length, 'drain')} without a reason: ${names.join(', ')}`,
    `factory queue set run${flag}, or give the drain its reason: factory queue set drain${flag} --reason "<why>"`,
  )
}

/** The plans hold two weeks of work at the pace of the last seven days. */
async function supply(context: AwayCheckContext): Promise<AwayLineResult> {
  const [{ projects }, loop] = await Promise.all([
    readAs(context, ProjectsAnswer, '/projects'),
    readAs(context, CapacityLoopAnswer, '/v1/capacity-loop', { days: String(SUPPLY_PACE_DAYS) }),
  ])
  const counted =
    (time(loop.window.to, 'the counted window end').getTime() -
      time(loop.window.from, 'the counted window start').getTime()) /
    DAY_MS
  if (!(counted > 0)) throw new Error('/v1/capacity-loop counted an empty window')
  const perDay = loop.throughput.total / counted
  const rows = projects.reduce((sum, p) => sum + (p.plan?.rows.filter((r) => r.state !== 'done').length ?? 0), 0)
  // nothing shipped: the factory is not moving, so no number of rows is a supply for the weeks away
  if (!(perDay > 0)) {
    return needed(
      'supply',
      `${plural(rows, 'row')} not done and nothing shipped in the counted window: 0 days of ${SUPPLY_DAYS}`,
      'factory read flow --format plain',
    )
  }
  const cover = rows / perDay
  const why = `${plural(rows, 'row')} not done, ${perDay.toFixed(0)} shipped per day: ${cover.toFixed(1)} days of ${SUPPLY_DAYS}`
  return cover >= SUPPLY_DAYS
    ? done('supply', why)
    : needed(
        'supply',
        why,
        'factory plan new <project>/<plan> --name <words> --outcome <sentence> (rows for the missing days)',
      )
}

/** The away record holds his dates, a reach, a work-repo rule and a credit cap, and ends when he is back. */
async function switchSet(context: AwayCheckContext): Promise<AwayLineResult> {
  const { record } = await readAs(context, AwayAnswer, '/v1/away')
  const { leave, until } = await datesOf(context)
  const set = `factory away set --from ${leave.toISOString()} --until ${until.toISOString()} --reach letter --work-repos park --credit-cap-usd <dollars>`
  if (!record || hasEnded(record, context.now))
    return needed('switch', record ? 'the away record is ended' : 'no away record is set', set)
  const missing = [
    ...(record.creditCapUsd === null ? ['a credit cap'] : []),
    ...(day(time(record.until, "the record's until")) !== day(until)
      ? [`its until is ${day(new Date(record.until))}, not ${day(until)}`]
      : []),
  ]
  if (missing.length) return needed('switch', `the away record lacks ${missing.join(' and ')}`, set)
  return done(
    'switch',
    `away ${day(new Date(record.from))} to ${day(new Date(record.until))}, reach ${record.reach}, work repos ${record.workRepos}, cap ${record.creditCapUsd} USD`,
  )
}

/** Each case the run's lines do not show GREEN, with what the drill printed for it instead. */
function unproven(tail: readonly string[]): string[] {
  return DRILL_CASES.filter((title) => !tail.some((line) => line.startsWith(`GREEN ${title}:`))).map((title) => {
    const marks = [`SKIPPED ${title}: `, `NOT GREEN ${title}: `]
    const printed = tail.find((line) => marks.some((mark) => line.startsWith(mark)))
    if (!printed) return `${title}: not in the output`
    const said = printed.startsWith('NOT') ? 'not green, ' : ''
    const reason = printed.slice(printed.indexOf(': ') + 2)
    const way =
      title === 'rollback' && reason.includes('differ in migrations')
        ? ' (deploy a commit without a migration, then run the drill again)'
        : ''
    return `${title}: ${said}${reason}${way}`
  })
}

/** Every case of the weekly drill's last run was GREEN, within 36 hours before he leaves. */
async function drill(context: AwayCheckContext): Promise<AwayLineResult> {
  const { leave } = await datesOf(context)
  const command = 'make drill (in the main checkout on the mini)'
  const text = await context.readFile(`${context.home}/${DRILL_STATE}`).catch((error: unknown) => {
    // only a missing file means it never ran; an unreadable one is a line that cannot be read
    if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return null
    throw error
  })
  if (text === null) return needed('drill', 'the drill has no jobrun state file: it never ran', command)
  const state = DrillState.safeParse(JSON.parse(text))
  if (!state.success)
    throw new Error(`the drill's state file did not parse: ${state.error.issues[0]?.message ?? 'unparseable'}`)
  const { rc, last_ok: lastOk, tail } = state.data
  const floor = new Date(leave.getTime() - DRILL_FRESH_HOURS * HOUR_MS)
  // a drill during a deploy or an unhealthy factory skips every case and still exits 0, and one case can be skipped alone
  const open = unproven(tail)
  if (rc !== 0 || open.length) {
    const failed = rc === 0 ? [] : [`the last drill run ended rc ${rc ?? 'unknown'}`]
    return needed('drill', [...failed, ...open].join('; '), command)
  }
  if (!lastOk) return needed('drill', 'the drill has no green run on record', command)
  if (time(lastOk, "the drill's last_ok") < floor) {
    return needed('drill', `last green ${lastOk}, needs ${whenWords(floor)} or later`, command)
  }
  return done('drill', `green ${lastOk}, within ${DRILL_FRESH_HOURS} hours before ${whenWords(leave)}`)
}

const CHECKS: Readonly<Record<AwayLine, (context: AwayCheckContext) => Promise<AwayLineResult>>> = {
  logins,
  signed,
  gates,
  drains,
  supply,
  switch: switchSet,
  drill,
}

/** One line, or every line: a line whose reads fail says so and never stops the others. */
export async function checkAway(context: AwayCheckContext, lines: readonly AwayLine[]): Promise<AwayLineResult[]> {
  return Promise.all(
    lines.map(async (line) => {
      try {
        return await CHECKS[line](context)
      } catch (error) {
        return {
          line,
          state: 'unreadable' as const,
          why: error instanceof Error ? error.message : String(error),
          command: '',
        }
      }
    }),
  )
}

/** The line as printed: `<line>: needed|done, <why>, run: <command>`. */
export const lineText = (result: AwayLineResult): string =>
  `${result.line}: ${result.state}, ${result.why}${result.command ? `, run: ${result.command}` : ''}`

/** The exit code of a set of lines: 2 when one cannot be read, else 0 while any is needed, 1 when all are done (the Errand check's convention). */
export const exitOf = (results: readonly AwayLineResult[]): number =>
  results.some((r) => r.state === 'unreadable')
    ? EXIT.usage
    : results.some((r) => r.state === 'needed')
      ? EXIT.ok
      : EXIT.general

const USAGE =
  'usage: away check <logins|signed|gates|drains|supply|switch|drill|all> [--leave <date>] [--until <date>] [--format json|plain]'

export function parseAwayCheck(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    options: {
      leave: { type: 'string' },
      until: { type: 'string' },
      format: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: true,
    strict: true,
  })
}

/** Reads over HTTP with the caller's token; the same read twice is asked once. */
function httpRead(io: Io): AwayRead {
  const endpoint = endpointOf(io.env)
  const cache = new Map<string, Promise<unknown>>()
  let credential: Promise<Credential> | undefined
  const fetchOnce = async (path: string, query: Record<string, string> | undefined): Promise<unknown> => {
    credential ??= credentialOf(io.env)
    const given = await credential
    const answer = await sendPatient(
      { ...endpoint, method: 'GET', path, query, token: given.token, timeoutMs: LONG_OPERATION_TIMEOUT_MS },
      restartPatience(io.env, (text) => sayInPassing(io, text)),
    )
    if (!answer.reached) throw new Error(`server unreachable at ${endpointName(endpoint)}: ${answer.reason}`)
    if (answer.status !== 200) {
      throw new Error(
        `${path} answered ${answer.status}${answer.status === 401 ? ` (${authHint(given.failure)})` : ''}`,
      )
    }
    return answer.json
  }
  return (path, query) => {
    const key = `${path}?${JSON.stringify(query ?? {})}`
    const known = cache.get(key)
    if (known) return known
    const fresh = fetchOnce(path, query)
    cache.set(key, fresh)
    return fresh
  }
}

const dateFlag = (value: string | undefined, flag: string): Date | undefined => {
  if (value === undefined) return undefined
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) throw usage(`--${flag} is not a date: ${value}`, USAGE)
  return date
}

/** `factory away check <line|all> [--leave <date>] [--until <date>]`: one line each, exit 0 while needed, 1 when done, 2 when unreadable. */
export async function awayCheckVerb(
  argv: readonly string[],
  io: Io,
  now: () => Date = () => new Date(),
): Promise<number> {
  let parsed: ReturnType<typeof parseAwayCheck>
  try {
    parsed = parseAwayCheck(argv)
  } catch (error) {
    throw usage(`away check: ${error instanceof Error ? error.message : String(error)}`, USAGE)
  }
  const { values, positionals } = parsed
  if (values.help) {
    io.out(
      `${USAGE}\n\nThe seven departure lines as read-only checks, one line of output each: "<line>: needed|done, why, run: the command that does it". Exit 0 while the line is still needed, 1 when it is done (the convention of errand request --check, so an Errand of a line closes itself), 2 when it cannot be read; \`all\` is 2 if any line cannot be read, else 0 while any is needed, else 1. logins: every mini login ends at least 7 days after --until. signed: no open Errand of need secret or approval older than 24 hours. gates: no open Decision but a look and no gate waiting for him. drains: no drain without a reason. supply: rows not done over the last 7 days' shipped per day, at least 14 days. switch: the away record holds his dates, a reach, a work-repo rule and a credit cap. drill: the weekly drill's last run ended rc 0 with all five cases GREEN within 36 hours before --leave. The dates are the flags, else the away record, else now and 14 days after it. Reads only.\n`,
    )
    return EXIT.ok
  }
  const [name, ...rest] = positionals
  if (!name || rest.length) throw usage('away check takes one line or all', USAGE)
  const lines = name === 'all' ? AWAY_LINES : AWAY_LINES.filter((line) => line === name)
  if (!lines.length) throw usage(`unknown line: ${name}`, `one of ${AWAY_LINES.join(', ')}, all`)
  const format: Format = values.format === undefined ? 'plain' : (values.format as Format)
  if (format !== 'json' && format !== 'plain') throw usage(`--format must be json or plain, got: ${values.format}`)
  const context: AwayCheckContext = {
    read: httpRead(io),
    readFile: (path) => io.readFile(path),
    now: now(),
    leave: dateFlag(values.leave, 'leave'),
    until: dateFlag(values.until, 'until'),
    home: io.env.HOME ?? '',
  }
  if (!context.home) throw new FactoryError('general', 'HOME is not set: the drill state file is under it')
  const results = await checkAway(context, lines)
  io.out(render(format, { lines: results }, results.map(lineText).join('\n')))
  return exitOf(results)
}
