import { type ClosedMember, joinByThing, latestRest, type LaterMatter, restsOn } from '../kernel/matter-groups.ts'
import type { IssueId } from '../kernel/ids.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import type { ErrandRecord } from '../domains/errands/ports.ts'
import { type IssueWriteError, type WriteDeps } from './issues.ts'
import { noteIssue, took } from './issue-owner.ts'
import type { WorkStore } from '../domains/work/ports.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** A sign that ends a rest: today only the MacBook in use. */
export type LaterSign = 'macbook'

export interface LaterRow {
  matterId: string
  /** null when a sign ends it */
  until: Date | null
  sign: LaterSign | null
  words: string | null
  by: string
  at: Date
  /** read only: the Errand the row names, once it has closed */
  closed?: ClosedMember | null
}

/** `factory.matters_later`, inside one transaction. */
export interface LaterStore {
  /** the rows that still rest at `now`: not ended, and no time or a time to come */
  open(now: Date): Promise<LaterRow[]>
  /** one row per item id; the latest one replaces the earlier */
  put(rows: readonly LaterRow[]): Promise<void>
  end(ids: readonly string[], at: Date): Promise<void>
  endSign(sign: LaterSign, at: Date): Promise<void>
}

/** The most open Errands a rest is spread over: the desk pass reads no more. */
const ERRAND_LIMIT = 500

/** Every item id that rests at `now`: those told, and the open Errands `restsOn` puts with one of them. */
export async function restingIds(
  stores: { later: LaterStore; errands: { openErrands(limit: number): Promise<ErrandRecord[]> } },
  now: Date,
): Promise<Set<string>> {
  const rows = await stores.later.open(now)
  const out = new Set(rows.map((row) => row.matterId))
  if (rows.length === 0) return out
  const open = await stores.errands.openErrands(ERRAND_LIMIT)
  const groups = joinByThing(open.map((errand) => ({ ...errand, since: errand.raisedAt.toISOString() })))
  for (const group of groups) {
    if (restsOn(group, rows).length > 0) for (const errand of group) out.add(errand.id)
  }
  return out
}

/**
 * A matter that goes on under another id (a corrected request, two Errands joined) keeps resting: the new one takes the
 * latest row of the old ones and its own.
 */
export async function carryRest(later: LaterStore, from: readonly string[], to: string, now: Date): Promise<void> {
  const ids = [...from, to]
  const held = latestRest((await later.open(now)).filter((row) => ids.includes(row.matterId)))
  if (held && held.matterId !== to) await later.put([{ ...held, matterId: to }])
}

export interface LaterDeps extends WriteDeps {
  uow: UnitOfWork<{ work: WorkStore; later: LaterStore }>
  /** what is his now, as `read yours` groups it; absent, the verb answers that it is not wired */
  matters?: () => Promise<Result<LaterMatter[], PortError>>
}

export interface LaterInput {
  id: string
  until?: Date | undefined
  sign?: LaterSign | undefined
  /** end the rest: the matter is his again */
  now?: boolean | undefined
  words?: string | undefined
  by: 'owner' | 'orchestrator'
}

export interface Latered {
  ids: string[]
  until: Date | null
  sign: LaterSign | null
  /** said when a default falls due while the matter rests */
  notice: string | null
  /** the Issues whose lead was told */
  told: IssueId[]
}

export type LaterError = { kind: 'unknown_matter'; id: string } | { kind: 'past' } | IssueWriteError

const WEEK_MS = 6 * 24 * 60 * 60_000

/** A time as he says it, in the host's zone: `Monday` and `09:00`, with the date when the weekday alone would mislead. */
function dayAndTime(at: Date, now: Date): [string, string] {
  const far = at.getTime() - now.getTime() > WEEK_MS
  const day = at.toLocaleDateString('en-GB', {
    weekday: 'long',
    ...(far ? { day: 'numeric', month: 'long' } : {}),
  })
  return [day, at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })]
}

/** The default he is told of: one due before the matter is back, or any at all when a sign brings it back. */
function noticeOf(matter: LaterMatter, until: Date | null, now: Date): string | null {
  const { taken } = matter
  if (!taken || (until && taken.at.getTime() >= until.getTime())) return null
  const [day, time] = dayAndTime(taken.at, now)
  const when = taken.at.getTime() > now.getTime() ? `on ${day} at ${time}` : 'at my next pass'
  return `I take "${taken.answer}" ${when}, as said. Answer before to change it.`
}

function leadLine(until: Date | null, words: string | null, now: Date): string {
  const what = until ? `not before ${dayAndTime(until, now).join(' ')}` : 'not before he is at the MacBook'
  return `He says: ${what}.${words ? ` His words: "${words}"` : ''}`
}

/**
 * The owner puts a matter off his list (`POST /v1/matters/:id/later`): every item of the matter gets the row, so it stays
 * resting whichever of them closes, and the lead of each of its Issues hears it once, as a note that wakes nobody (`factory`
 * is its actor, so a review wait is not ended by it). A repeat of the same words replays the same note.
 */
export async function matterLater(
  deps: LaterDeps,
  input: LaterInput,
): Promise<Result<Latered, LaterError | PortError>> {
  if (!deps.matters) return err({ kind: 'refused', detail: 'the list of matters is not wired' })
  const matters = await deps.matters()
  if (!matters.ok) return matters
  const matter = matters.value.find((one) => one.ids.includes(input.id))
  if (!matter) return err({ kind: 'unknown_matter', id: input.id })
  const now = deps.clock.now()
  if (input.now) {
    const ended = await deps.uow.run(async ({ later }) => {
      const resting = restsOn(matter.members, await later.open(now)).map((row) => row.matterId)
      return ok(await later.end([...new Set([...matter.ids, ...resting])], now))
    })
    if (!ended.ok) return ended
    return ok({ ids: matter.ids, until: null, sign: null, notice: null, told: [] })
  }
  const until = input.until ?? null
  if (until && until.getTime() <= now.getTime()) return err({ kind: 'past' })
  const sign = input.sign ?? null
  const words = input.words ?? null
  const stored = await deps.uow.run(async ({ later }) => {
    const held = latestRest(restsOn(matter.members, await later.open(now)))
    const same = held?.sign === sign && held.words === words && held.until?.getTime() === until?.getTime()
    const at = same ? held.at : now
    await later.put(matter.ids.map((matterId) => ({ matterId, until, sign, words, by: input.by, at })))
    return ok(at)
  })
  if (!stored.ok) return stored
  const told: IssueId[] = []
  for (const issueId of matter.issues) {
    const noted = await noteIssue(deps, {
      issueId,
      text: leadLine(until, words, now),
      actor: 'factory',
      call: `later-${matter.ids[0]}-${stored.value.getTime()}-${until?.getTime() ?? sign}`,
    })
    if (!noted.ok) return noted
    // a closed Issue refuses the note: nobody there heard it
    if (took(noted.value.noted)) told.push(issueId)
  }
  return ok({ ids: matter.ids, until, sign, notice: noticeOf(matter, until, now), told })
}
