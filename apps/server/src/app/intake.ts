import { createAlerts } from './intake-alerts.ts'
import { createEntry } from './intake-entry.ts'
import { createHeld } from './intake-held.ts'
import { createLedger, type IntakeDeps } from './intake-kit.ts'
import { createNotices } from './intake-notice.ts'
import { createPollers } from './intake-pollers.ts'
import { createQuarantine } from './intake-quarantine.ts'
import { createReceive } from './intake-receive.ts'
import { createRoutes } from './intake-routes.ts'
import { createHeal } from './intake-heal.ts'
import { createSignals } from './intake-signals.ts'

export { envelopeOfRequest } from './intake-envelope.ts'
export { DEFAULT_INTAKE_SETTINGS, type IntakeDeps, type IntakeError, type IntakeWrites } from './intake-kit.ts'

/**
 * Intake: what happens to a signal from the door to an Issue. The one export other code calls; each part below is a module
 * that takes its dependencies as one object, so a part can be read, and tested, without the others' bodies.
 */
export function createIntake(deps: IntakeDeps) {
  const ledger = createLedger(deps)
  const alerts = createAlerts({ deps, ledger })
  const signals = createSignals({ deps, ledger, alerts })
  const quarantine = createQuarantine({ deps, ledger })
  const receive = createReceive({ deps, alerts, signals, quarantine })
  const routes = createRoutes({ deps, alerts })
  const notices = createNotices({ deps })
  const held = createHeld({ deps, routes, ledger, notices })
  const entry = createEntry({ deps, receive })
  const heal = createHeal({ deps, alerts, routes, quarantine, notices })
  const pollers = createPollers({ deps, receive })

  return {
    receive: receive.receive,
    file: entry.file,
    alert: entry.alert,
    feedback: entry.feedback,
    promote: held.promote,
    dismiss: held.dismiss,
    turnAway: held.turnAway,
    join: held.join,
    list: held.list,
    doorReport: entry.doorReport,
    routes: routes.routes,
    setRoute: routes.setRoute,
    removeRoute: routes.removeRoute,
    heal: heal.heal,
    healthLines: routes.healthLines,
    sink: pollers.sink,
  }
}

export type Intake = ReturnType<typeof createIntake>
