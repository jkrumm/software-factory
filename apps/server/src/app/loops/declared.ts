import { ASKS_LOOP } from './asks.ts'
import { PIN_LOOP } from './pin.ts'
import { PRODUCT_LIVE_LOOP } from './product-live.ts'
import { BASALT_DRIFT_LOOP } from './basalt-drift.ts'
import { BATCH_LOOP } from './batch.ts'
import { CHAT_POSTS_LOOP } from './chat-posts.ts'
import { CI_LEDGER_LOOP } from './ci-ledger.ts'
import { CHECKPOINTS_LOOP, LEADS_LOOP, PLANNING_LOOP, SEND_LOOP, WATCH_LOOP } from './composed.ts'
import { DESK_LOOP } from './desk.ts'
import { ERRANDS_LOOP } from './errands.ts'
import { FIX_CAUSES_LOOP } from './fix-causes.ts'
import { FRICTION_LOOP } from './friction.ts'
import { HOST_LOOP } from './host.ts'
import { HYGIENE_LOOP } from './hygiene.ts'
import { LETTER_LOOP } from './letter.ts'
import { MARK_CROPS_LOOP } from './mark-crops.ts'
import { REAPER_LOOP } from './reaper.ts'
import { RELEASE_LOOP } from './release.ts'
import { REVIEWS_LOOP } from './reviews.ts'
import type { LoopDeclaration } from './runner.ts'
import { SCREEN_LOOP } from './screen.ts'
import { SELFWATCH_LOOP } from './selfwatch.ts'
import { SHIFTS_LOOP } from './shifts.ts'
import { STEWARD_LOOP } from './steward.ts'
import { TEAM_LOOP } from './team.ts'
import { TELEMETRY_REVIEW_LOOP } from './telemetry-review.ts'
import { THREADS_LOOP } from './threads.ts'
import { THROUGHPUT_LOOP } from './throughput.ts'
import { TRIAGE_LOOP } from './triage.ts'
import { WORTH_LOOP } from './worth.ts'

/**
 * Every loop the server runs, as declared beside its pass. The cadence table (`settings.ts`), the loops table of
 * docs/architecture.md read this list; `test/loops/declared.test.ts` holds it equal to the contract's `LOOP_NAMES`.
 */
export const DECLARED_LOOPS: readonly LoopDeclaration[] = [
  LEADS_LOOP,
  PLANNING_LOOP,
  WATCH_LOOP,
  CHECKPOINTS_LOOP,
  SEND_LOOP,
  STEWARD_LOOP,
  TRIAGE_LOOP,
  FRICTION_LOOP,
  HYGIENE_LOOP,
  SCREEN_LOOP,
  FIX_CAUSES_LOOP,
  SELFWATCH_LOOP,
  CI_LEDGER_LOOP,
  BATCH_LOOP,
  RELEASE_LOOP,
  HOST_LOOP,
  REAPER_LOOP,
  ERRANDS_LOOP,
  REVIEWS_LOOP,
  DESK_LOOP,
  THROUGHPUT_LOOP,
  BASALT_DRIFT_LOOP,
  TELEMETRY_REVIEW_LOOP,
  TEAM_LOOP,
  SHIFTS_LOOP,
  LETTER_LOOP,
  ASKS_LOOP,
  PIN_LOOP,
  MARK_CROPS_LOOP,
  PRODUCT_LIVE_LOOP,
  THREADS_LOOP,
  CHAT_POSTS_LOOP,
  WORTH_LOOP,
]
