import { joinByThing, wasWith } from '../kernel/matter-groups.ts'
import { plainAct } from '@software-factory/contract'
import { deepLink, errandPage, endsByMorning, sittingPage } from '../domains/checkpoints/page.ts'
import { atMacbook } from '../kernel/at-macbook.ts'
import type { ErrandId } from '../domains/errands/errand.ts'
import { joinedNote, replacedNote } from '../domains/errands/joined.ts'
import { needOf } from '../domains/errands/need.ts'
import type { ErrandRecord } from '../domains/errands/ports.ts'
import type { IssueId } from '../kernel/ids.ts'
import type { CheckpointStores } from './checkpoints.ts'
import { issueOf, waitingOn } from './issue-reads.ts'

/** The pages an Errand sends the owner (`docs/checkpoints.md` "Pages of an Errand"). */

/** How many earlier Errands of a matter are walked for a page already sent. */
const WALKED = 20
/** The sitting's notice goes at most once in this long. */
const NOTICE_EVERY_MS = 6 * 3_600_000

/** The Errands this one took over, what it returns and what was joined into it, and theirs in turn. */
async function earlierOf(stores: CheckpointStores, errand: ErrandRecord): Promise<ErrandId[]> {
  const out = new Set<ErrandId>()
  const next = [errand]
  for (let one = next.pop(); one && out.size < WALKED; one = next.pop()) {
    const before = [
      ...(one.returns ? [one.returns] : []),
      ...(await stores.errands.closedUnder(joinedNote(one.id))),
      ...(await stores.errands.closedUnder(replacedNote(one.id))),
    ]
    for (const id of before) {
      if (id === errand.id || out.has(id)) continue
      out.add(id)
      const record = await stores.errands.errand(id)
      if (record) next.push(record)
    }
  }
  return [...out]
}

/** The Errands this one is the same matter as: those it took over, and the open ones of the same need and thing. */
async function sameMatter(stores: CheckpointStores, errand: ErrandRecord): Promise<ErrandId[]> {
  const out = await earlierOf(stores, errand)
  if (errand.thing === null) return out
  const self = { ...errand, since: errand.raisedAt.toISOString() }
  for (const other of await stores.errands.openErrands(500)) {
    if (other.id !== errand.id && joinByThing([self, { ...other, since: other.raisedAt.toISOString() }]).length === 1)
      out.push(other.id)
  }
  return out
}

/**
 * Of the Errands among `closed`, those whose page is still the only one of an open matter: an open Errand with no page of
 * its own took them over (it returns them, or they were joined into or replaced by it), or is the same need and thing and
 * was raised before they closed. It planned none because theirs stood (`planErrandPage`), so theirs stays on the line.
 */
export async function standingForOpen(stores: CheckpointStores, closed: readonly string[]): Promise<Set<string>> {
  const held = new Set<string>()
  const done: ErrandRecord[] = []
  for (const id of closed.filter((one) => one.startsWith('errand_'))) {
    const record = await stores.errands.errand(id as ErrandId)
    if (record) done.push(record)
  }
  if (done.length === 0) return held
  for (const open of await stores.errands.openErrands(500)) {
    if (await stores.checkpoints.pagedAmong([open.id])) continue
    for (const id of await earlierOf(stores, open)) held.add(id)
    const member = { ...open, since: open.raisedAt.toISOString() }
    for (const one of done) {
      if (one.doneAt === null) continue
      const closed = { ...one, since: one.raisedAt.toISOString(), doneAt: one.doneAt.toISOString() }
      if (wasWith(closed, [member])) held.add(one.id)
    }
  }
  return held
}

/** The Issues that wait for this Errand right now: its own and those that joined it. */
async function waitersOf(stores: CheckpointStores, errand: ErrandRecord) {
  const joined = (await stores.errands.joinsOf(errand.id)).map((join) => join.issueId)
  const ids: IssueId[] = [...(errand.issueId && !errand.unwaited ? [errand.issueId] : []), ...joined]
  const out = []
  for (const id of new Set(ids)) {
    const issue = await issueOf(stores.work, id)
    if (issue && waitingOn(issue, 'errand', errand.id)) out.push(issue)
  }
  return out
}

/**
 * The page of an Errand that reached the owner, in the transaction that let it through: once per matter, and only when
 * an Issue of a building plan waits for it, an incident does, or it ends before the next morning. Everything else is on
 * his list and in the sitting's notice. A matter that comes back or joins another sends no second one.
 */
export async function planErrandPage(
  stores: CheckpointStores,
  consoleUrl: string,
  errand: ErrandRecord,
  at: Date,
  minutes: number | null = errand.card?.minutes ?? null,
): Promise<void> {
  const waiters = await waitersOf(stores, errand)
  const building = new Set(await stores.errands.inBuildingPlan(waiters.map((issue) => issue.id)))
  // an incident first: its page is filed under it, and only an incident's goes out in quiet hours and while away
  const stops = waiters.find((issue) => issue.kind === 'incident') ?? waiters.find((issue) => building.has(issue.id))
  const endsAt = endsByMorning(errand.expiresAt, at)
  if (!stops && !endsAt) return
  const same = await sameMatter(stores, errand)
  const page = errandPage({
    link: deepLink(consoleUrl, errand.id),
    errand: errand.id,
    act: plainAct(errand.summary, null),
    minutes,
    stops: stops ? { id: stops.id, repo: stops.repo, title: stops.title } : null,
    endsAt,
  })
  // its own page too: planning it again would send it again
  if (!(await stores.checkpoints.pagedAmong([errand.id, ...same]))) await stores.checkpoints.planPage(page, at)
  // an incident came to a matter whose page still waits: held for the morning under another Issue, it would be late
  else if (stops?.kind === 'incident') await stores.checkpoints.refilePage([errand.id, ...same], page)
}

/** An Issue began to wait for an Errand that may be with him already: its page goes now, if the matter had none. */
export async function pageJoined(stores: CheckpointStores, consoleUrl: string, id: ErrandId, at: Date): Promise<void> {
  const errand = await stores.errands.errand(id)
  if (errand?.doneAt !== null || errand.reachedOwnerAt === null) return
  await planErrandPage(stores, consoleUrl, errand, at)
}

/**
 * At his return, with matters waiting for the MacBook: one notice with the address of the sitting, at most once in six
 * hours, instead of a dialog per command. Answers whether one was planned.
 */
export async function planSittingNotice(
  stores: CheckpointStores,
  consoleUrl: string,
  open: readonly ErrandRecord[],
  at: Date,
): Promise<boolean> {
  const mine = open.filter(
    (errand) =>
      errand.reachedOwnerAt !== null && errand.doneAt === null && atMacbook(errand.need ?? needOf(errand), errand.host),
  )
  if (mine.length === 0) return false
  const last = await stores.checkpoints.lastSittingNotice()
  if (last && at.getTime() - last.getTime() < NOTICE_EVERY_MS) return false
  const matters = joinByThing(mine.map((errand) => ({ ...errand, since: errand.raisedAt.toISOString() })))
  const minutes = matters.reduce(
    (sum, members) => sum + Math.max(0, ...members.flatMap((errand) => errand.card?.minutes ?? [])),
    0,
  )
  return stores.checkpoints.planPage(sittingPage({ consoleUrl, minutes: minutes || null, at }), at)
}
