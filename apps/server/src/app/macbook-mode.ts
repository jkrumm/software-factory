import type { MacbookMode, MacbookModeModel } from '@software-factory/contract'
import type { SQL } from 'bun'
import type { MacbookControl, MacbookStatus } from '../domains/capacity/ports.ts'
import type { ChangeStore } from '../domains/improve/changes.ts'
import type { Clock } from '../kernel/clock.ts'
import type { OwnerActor } from '../kernel/events.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import { readLastAnswer } from '../read/macbook.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/** The source of the change a switch writes: what `Undo` in the list of changes looks for. */
const MACBOOK_CHANGE_SOURCE = 'macbook mode'

export interface MacbookModeDeps {
  control: MacbookControl
  /** the step host's name in the settings */
  host: string
  uow: UnitOfWork<{ changes: ChangeStore }>
  sql: SQL
  clock: Clock
}

/** The words of a switch's change up to the mode it set. */
const switchedTo = (mode: MacbookMode): string => `MacBook runner mode: ${mode}`

/** The MacBook's runner mode: read from the MacBook itself, switched there and written as an order. No transaction is open while it is asked. */
export function macbookMode({ control, host, uow, sql, clock }: MacbookModeDeps) {
  const view = async (status: MacbookStatus | null, changed: boolean): Promise<MacbookModeModel> => ({
    at: clock.now().toISOString(),
    reachable: status !== null,
    mode: status?.mode ?? null,
    state: status?.state ?? null,
    offered: status?.offered ?? null,
    reasons: [...(status?.reasons ?? [])],
    since: status === null ? ((await readLastAnswer(sql, host))?.toISOString() ?? null) : null,
    changed,
  })

  return {
    status: async (): Promise<MacbookModeModel> => view(await control.read(), false),

    async set(mode: MacbookMode, by: OwnerActor): Promise<Result<MacbookModeModel, PortError>> {
      const before = await control.read()
      if (before === null) return err(portError('gone', 'the MacBook does not answer'))
      if (before.mode === mode) {
        // a mode that lapsed or was set on the MacBook leaves the order for another mode standing: it ends here
        const ended = await uow.run(async ({ changes }) => {
          await changes.endSource(MACBOOK_CHANGE_SOURCE, clock.now(), switchedTo(mode))
          return ok(null)
        })
        return ended.ok ? ok(await view(before, false)) : ended
      }
      if (!(await control.set(mode))) return err(portError('refused', `runner-mode ${mode} did not succeed`))
      const after = await control.read()
      const now = clock.now()
      const recorded = await uow.run(async ({ changes }) => {
        await changes.endSource(MACBOOK_CHANGE_SOURCE, now)
        await changes.insert({
          key: `macbook-mode:${now.toISOString()}`,
          at: now,
          what: `${switchedTo(mode)}${before.mode ? ` (was ${before.mode})` : ''}`,
          project: null,
          issue: null,
          ref: null,
          by,
          figure: '',
          limit: null,
          before: before.mode === null ? null : { text: before.mode, value: null, unit: null },
          source: MACBOOK_CHANGE_SOURCE,
          kind: 'order',
        })
        return ok(null)
      })
      return recorded.ok ? ok(await view(after, true)) : recorded
    },
  }
}

export type MacbookModes = ReturnType<typeof macbookMode>
