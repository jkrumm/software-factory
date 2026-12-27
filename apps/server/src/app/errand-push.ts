import type { ErrandPushOutcome } from '@software-factory/contract'
import { PUSH_UNREACHABLE, pushRefusal } from '../domains/errands/desk.ts'
import type { ErrandId } from '../domains/errands/errand.ts'
import { err, ok } from '../kernel/result.ts'
import { reportLine } from '../kernel/telemetry.ts'
import type { CheckpointResult } from './checkpoints.ts'
import { type DeskDeps, pushOne } from './loops/desk.ts'

export type PushDeps = Pick<DeskDeps, 'checkpoints' | 'desk' | 'push'> & { dialogs: Set<string> }

/**
 * His Run: the command of one Errand, as stored, as a dialog on the MacBook now. It takes the id and never a command, so
 * what the page shows is what runs. It answers once the MacBook is known to be there, not when he has clicked: the
 * dialog's end closes the Errand on its own. Twice at once, or while its dialog is open, shows one dialog.
 */
export function errandPusher(deps: PushDeps) {
  const starting = new Map<ErrandId, Promise<CheckpointResult<ErrandPushOutcome>>>()

  const start = async (id: ErrandId): Promise<CheckpointResult<ErrandPushOutcome>> => {
    const read = await deps.checkpoints.uow.run(async ({ errands }) => ok(await errands.errand(id)))
    if (!read.ok) return read
    const errand = read.value
    if (!errand) return err({ kind: 'not_found', what: 'Errand', id })
    const no = pushRefusal(errand, deps.checkpoints.clock.now())
    if (no) return err({ kind: 'invalid', detail: `${id} (${errand.summary.slice(0, 80)}): ${no}` })
    // the dialog is claimed before the MacBook is asked anything, so the desk pass cannot open a second one meanwhile
    if (deps.dialogs.has(id)) return ok('shown')
    deps.dialogs.add(id)
    const seen = await deps.push.inUse()
    if (seen === 'silent' || seen === 'locked') {
      deps.dialogs.delete(id)
      return ok(seen === 'silent' ? 'not_reached' : 'locked')
    }
    void pushOne(
      { ...deps, problem: (line) => reportLine('warn', `errand push: ${line}`, 'errand.push_failed', { ref: id }) },
      id,
    )
      .then((shown) => {
        if (!shown.ok || shown.value === 'unreachable')
          reportLine(
            'warn',
            `errand push: ${id}: ${shown.ok ? `the MacBook did not answer (exit ${PUSH_UNREACHABLE})` : JSON.stringify(shown.error)}`,
            'errand.push_failed',
            { ref: id },
          )
      })
      .finally(() => deps.dialogs.delete(id))
    return ok('shown')
  }

  return (id: ErrandId): Promise<CheckpointResult<ErrandPushOutcome>> => {
    const open = starting.get(id)
    if (open) return open
    const run = start(id).finally(() => starting.delete(id))
    starting.set(id, run)
    return run
  }
}
