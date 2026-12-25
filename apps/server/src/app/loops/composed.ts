import { declareLoop } from './runner.ts'

/**
 * The loops whose pass is composed in `compose-loops.ts` from ports other modules own, declared here: the others declare
 * themselves beside their pass.
 */

/** The leads' tick: a worktree made or removed takes minutes and must not hold the next pass back. */
export const LEADS_LOOP = declareLoop({ name: 'leads', onChange: true, maxPasses: 4 })

export const PLANNING_LOOP = declareLoop({ name: 'planning', onChange: true })

/**
 * One Watch check runs `make verify` and the repo's make targets, ten minutes each at most: past the watchdog's default.
 * One pass at a time: the pass itself runs two checks side by side (`checkWatches`).
 */
export const WATCH_LOOP = declareLoop({ name: 'watch', hangMs: 60 * 60_000 })

export const CHECKPOINTS_LOOP = declareLoop({ name: 'checkpoints', onChange: true, askedIn: ['app/checkpoints-*.ts'] })

export const SEND_LOOP = declareLoop({ name: 'send', onChange: true })
