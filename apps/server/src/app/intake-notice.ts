import { closedNote } from '../domains/errands/request.ts'
import type { ErrandId } from '../domains/errands/errand.ts'
import { monitorNotice } from '../domains/intake/notice.ts'
import type { MonitorNotice, SignalRow, UnroutedRow } from '../domains/intake/ports.ts'
import { monitorOf } from '../domains/intake/rules.ts'
import { MONITOR_NOTICE_SOURCE } from '../kernel/hands.ts'
import { key as keyOf } from '../kernel/keys.ts'
import { ok } from '../kernel/result.ts'
import { type IntakeDeps, type Out, type Stores } from './intake-kit.ts'

/**
 * The one notice to the owner about a monitor that is down with no route and no repo to file it in: a standalone Errand,
 * the list of what only his hands settle. One per outage: its key carries when the outage began, so a second look, a
 * repeated `down` or his own done raises nothing again. The monitor's `up` (or a route) closes it.
 */
export function createNotices(d: { deps: IntakeDeps }) {
  const { uow, clock, ids } = d.deps

  /** The unrouted monitor a quarantined signal stands for, while it is still down with no route; else null. */
  async function stillDown(s: Stores, row: SignalRow): Promise<(UnroutedRow & { downSince: Date }) | null> {
    const { signal, alert } = row.received
    if (!alert || (alert.facts as { unrouted?: unknown } | null)?.unrouted !== true) return null
    const monitor = monitorOf(alert)
    if (await s.intake.routeFor(signal.source, monitor)) return null
    const waiting = await s.intake.unroutedOne(signal.source, monitor)
    if (!waiting || waiting.group || waiting.status !== 'down' || !waiting.downSince) return null
    return { ...waiting, downSince: waiting.downSince }
  }

  async function tellIn(s: Stores, signalId: string, row: UnroutedRow & { downSince: Date }): Promise<void> {
    const errandKey = keyOf('errand', 'monitor-down', row.source, row.monitor, row.downSince.toISOString())
    let id = (await s.errands.errandByKey(errandKey))?.id
    if (!id) {
      const at = clock.now()
      id = ids.next('errand')
      const { summary, detail } = monitorNotice(row, row.downSince)
      const stored = await s.errands.insertErrand({
        id,
        key: errandKey,
        issueId: null,
        attempt: null,
        summary,
        detail,
        raisedAt: at,
        doneAt: null,
        doneNote: null,
        reachedOwnerAt: at,
        screenTries: 0,
        screenRetryAt: null,
        screenBy: null,
        screenNote: null,
        turnedAwayAt: null,
        source: MONITOR_NOTICE_SOURCE,
        command: null,
        checkCommand: null,
        doneWhen: null,
        host: 'any',
        expiresAt: null,
        requestKey: null,
        closedKind: null,
        closedBy: null,
        checkAt: null,
        checkNote: null,
        checkFails: 0,
        checkNeededAt: null,
        neededAt: null,
        runAttempts: 0,
        runStatus: null,
        runExit: null,
        runAt: null,
        runHead: null,
        runTail: null,
        pushedAt: null,
        screenWait: null,
        need: 'hands',
        approvedAt: null,
        matchKey: null,
        about: null,
        thing: null,
      })
      if (!stored) throw new Error(`the notice ${errandKey} is stored already`)
    }
    await s.intake.putNotice({
      source: row.source,
      monitor: row.monitor,
      errandId: id,
      signalId,
      downSince: row.downSince,
    })
  }

  /** Why a notice no longer holds, or null while its outage goes on. */
  async function overBecause(s: Stores, notice: MonitorNotice): Promise<string | null> {
    if (await s.intake.routeFor(notice.source, notice.monitor)) return 'the monitor has a route now'
    const row = await s.intake.unroutedOne(notice.source, notice.monitor)
    const same = row?.status === 'down' && row.downSince?.getTime() === notice.downSince.getTime()
    return same ? null : 'the monitor is up again'
  }

  /** Closes every notice whose outage ended: the Errand, and the signal it stood for. */
  async function clearNotices(): Out<void> {
    return uow.run(async (s) => {
      for (const notice of await s.intake.notices()) {
        const why = await overBecause(s, notice)
        if (why === null) continue
        const at = clock.now()
        const errandId = notice.errandId as ErrandId
        const errand = await s.errands.errand(errandId)
        if (errand && !errand.doneAt)
          await s.errands.finishErrand(errandId, at, closedNote('not_needed', why), { kind: 'not_needed', by: 'loop' })
        const signal = await s.intake.signal(notice.signalId)
        if (signal?.state === 'held')
          await s.intake.setSignal(signal.id, {
            state: 'dismissed',
            issueId: null,
            dismissal: { reason: why, by: 'screen', at },
          })
        await s.intake.removeNotice(notice.source, notice.monitor)
      }
      return ok(undefined)
    })
  }

  return { stillDown, tellIn, clearNotices }
}

export type Notices = ReturnType<typeof createNotices>
