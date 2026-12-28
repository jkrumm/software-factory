import type { ErrandNeededAnswer } from '@software-factory/contract'
import type { CardlessErrand, CheckRunner, ErrandRecord, ErrandStore } from '../../domains/errands/ports.ts'
import { fieldsOf, missingOf, withScreenCard } from '../../kernel/errand-card.ts'
import { errandScreenFields } from '../../domains/errands/errand.ts'
import {
  brokenLine,
  CHECK_BROKEN_NOTE,
  type CheckRun,
  CHECK_FAILS_NOTED,
  CHECKS_PER_PASS,
  closedNote,
  errandVerdict,
  EVIDENCE_DAYS,
  evidenceLines,
  NEEDED_AFTER_MS,
  NEEDED_PER_PASS,
  probeOf,
} from '../../domains/errands/request.ts'
import { exitedNeededNote, exitedNote, STILL_NEEDED_NOTE } from '../../kernel/run.ts'
import { MONITOR_NOTICE_SOURCE } from '../../kernel/hands.ts'
import type { Clock } from '../../kernel/clock.ts'
import type { AgwPort } from '../../kernel/agw.ts'
import { WORKFLOWS } from '../../kernel/workflows.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import { scrub } from '../../kernel/scrub.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { declareLoop, passLoop, problemText, type Problem, type LoopSpec, type LoopWiring } from './runner.ts'

/** What running one Errand's check needs; the desk pass shares it. */
export interface CheckDeps {
  uow: UnitOfWork<{ errands: ErrandStore }>
  clock: Clock
  checks: CheckRunner
  /** ends an Errand whose check says it is no longer needed; default: close the request (no Issue to tell) */
  resolve?: (errand: ErrandRecord, why: string) => Promise<boolean>
  /** tells the lead whose Issue waits on the Errand that its check is broken (once); a request has no one to tell */
  broken?: (errand: ErrandRecord, line: string) => Promise<void>
  /** hears the check run that said the Errand is still needed (exit 0), with what it printed */
  stillNeeded?: (errand: ErrandRecord, run: CheckRun) => void
  /** ends a request by the loop's own finding and tells the Issues that joined it; default: close the row (no one joined) */
  end?: (
    errand: ErrandRecord,
    how: { kind: 'not_needed' | 'expired'; by: 'check' | 'judge' | 'loop'; why: string },
  ) => Promise<boolean>
}

export interface ErrandsDeps extends CheckDeps {
  agw: AgwPort
}

export interface ErrandsPass {
  /** the open standalone Errands the pass looked at */
  looked: number
  expired: number
  /** closed because their check, once exit 0, exited 1..125 */
  checkedOut: number
  /** closed because the still-needed workflow said so */
  judgedOut: number
  /** checks that exited 0 */
  kept: number
  /** checks that could not answer (missing command, timeout, signal) */
  unrunnable: number
  /** Errands the still-needed workflow looked at and kept, or could not answer for */
  looks: number
  /** Errands whose card the screen wrote */
  cards: number
  problems: Problem[]
}

type Out<T> = Promise<Result<T, PortError>>

/** Open standalone Errands read in one pass; a queue this long is a problem of its own. */
const READ_LIMIT = 500
/** A failed look of the still-needed workflow is tried again after this long, not after a whole day. */
const NEEDED_RETRY_MS = WORKFLOWS.errandNeeded.retry.backoffMs

/** Words calls in one pass, and tries of one Errand: each is an agent's run. */
const CARDS_PER_PASS = 5
const CARD_TRIES = 3

/** Who asked, as the screen's identifier for a repo: a source may hold a colon (`agent:<repo>`). */
const repoOfSource = (source: string | null): string =>
  (source ?? '')
    .replace(/^agent:/, '')
    .replace(/[^A-Za-z0-9._/-]/g, '-')
    .slice(0, 200) || 'unknown'

const cut = (text: string, max = 300): string => text.replace(/\s+/g, ' ').trim().slice(0, max)

/** Closes the Errand if it is still open; false when it was closed under the pass (the owner acted first). */
async function close(
  deps: CheckDeps,
  errand: ErrandRecord,
  kind: 'not_needed' | 'expired',
  by: 'check' | 'judge' | 'loop',
  why: string,
): Promise<boolean> {
  if (deps.end) return deps.end(errand, { kind, by, why })
  const done = await deps.uow.run(async ({ errands }) =>
    ok(await errands.finishErrand(errand.id, deps.clock.now(), closedNote(kind, why), { kind, by })),
  )
  return done.ok && done.value
}

async function noteCheck(
  deps: CheckDeps,
  errand: ErrandRecord,
  note: string,
  fails: number,
  needed = false,
): Promise<void> {
  await deps.uow.run(async ({ errands }) =>
    ok(await errands.recordCheck(errand.id, { at: deps.clock.now(), note, fails, needed })),
  )
}

/** Runs the Errand's probe (`probeOf`), outside any transaction, and acts on the answer; nothing with none. */
export async function runCheck(
  deps: CheckDeps,
  errand: ErrandRecord,
  pass: Pick<ErrandsPass, 'kept' | 'checkedOut' | 'unrunnable' | 'problems'>,
): Promise<void> {
  const command = probeOf(errand)
  if (command === null) return
  const run = await deps.checks.run(command)
  const verdict = errandVerdict(run, errand)
  if (verdict === 'needed') {
    pass.kept++
    // an owner's done that the check overruled keeps saying so until the Errand closes
    const kept = errand.checkNote?.startsWith(STILL_NEEDED_NOTE) ? errand.checkNote : exitedNeededNote(run.exit)
    await noteCheck(deps, errand, kept, 0, true)
    deps.stillNeeded?.(errand, run)
    return
  }
  if (verdict === 'not_needed') {
    const said = exitedNote(run.exit, run.output)
    const closed = deps.resolve
      ? await deps.resolve(errand, said)
      : await close(deps, errand, 'not_needed', 'check', said)
    if (closed) pass.checkedOut++
    return
  }
  pass.unrunnable++
  const fails = errand.checkFails + 1
  if (verdict === 'broken') {
    const line = brokenLine(run)
    await noteCheck(deps, errand, `${CHECK_BROKEN_NOTE}: ${line}; the owner's done still closes it`, fails)
    // told once: a note that already says broken was told (the tell's key keeps a repeat quiet too)
    if (!errand.checkNote?.startsWith(CHECK_BROKEN_NOTE)) await deps.broken?.(errand, line)
    if (fails === 1 || fails === CHECK_FAILS_NOTED)
      pass.problems.push({
        level: 'warn',
        code: 'errand_check_broken',
        line:
          fails === 1
            ? `${errand.id}: ${CHECK_BROKEN_NOTE}: ${line}`
            : `${errand.id}: its check could not run ${fails} times in a row (${line})`,
      })
    return
  }
  const why = run.timedOut
    ? 'timed out'
    : run.exit === null
      ? `did not start: ${cut(run.output, 160)}`
      : `exit ${run.exit}`
  await noteCheck(
    deps,
    errand,
    fails >= CHECK_FAILS_NOTED
      ? `the check could not run ${fails} times in a row (${why}); the request stays open`
      : `the check could not run (${why})`,
    fails,
  )
  if (fails === CHECK_FAILS_NOTED)
    pass.problems.push({
      level: 'warn',
      code: 'errand_check_unrunnable',
      line: `${errand.id}: its check could not run ${fails} times in a row (${why})`,
    })
}

/** The still-needed look at an Errand that has no check: the request and the facts the factory holds, one call, outside any transaction. */
async function lookAt(
  deps: ErrandsDeps,
  errand: ErrandRecord,
  all: readonly ErrandRecord[],
  pass: ErrandsPass,
): Promise<void> {
  const now = deps.clock.now()
  pass.looks++
  const siblings = all.filter((other) => other.source === errand.source)
  const answered = await deps.agw.run(
    'errandNeeded',
    {
      errand: {
        id: errand.id,
        source: errand.source ?? 'unknown',
        summary: scrub(errand.summary).slice(0, 200),
        detail: errand.detail === null ? null : scrub(errand.detail).slice(0, 4000),
        command: errand.command === null ? null : scrub(errand.command).slice(0, 2000),
        host: errand.host ?? 'any',
        raisedAt: errand.raisedAt.toISOString(),
        ageHours: Math.max(0, Math.floor((now.getTime() - errand.raisedAt.getTime()) / 3_600_000)),
      },
      evidence: evidenceLines(errand.id, siblings, now, (text) => cut(scrub(text), 200)),
    },
    WORKFLOWS.errandNeeded.key(errand.id, Math.floor(now.getTime() / NEEDED_AFTER_MS)),
  )
  if (!answered.ok) {
    pass.problems.push(`${errand.id}: ${answered.error.kind}: ${answered.error.detail}`.slice(0, 300))
    // the look counts as made, early enough that the next one comes in hours, not a day
    await deps.uow.run(async ({ errands }) =>
      ok(
        await errands.recordNeeded(errand.id, {
          at: new Date(now.getTime() - NEEDED_AFTER_MS + NEEDED_RETRY_MS),
          note: 'the still-needed look could not be made',
        }),
      ),
    )
    return
  }
  const answer: ErrandNeededAnswer = answered.value
  if (answer.verdict === 'not_needed') {
    if (await close(deps, errand, 'not_needed', 'judge', cut(answer.reason))) pass.judgedOut++
    return
  }
  await deps.uow.run(async ({ errands }) =>
    ok(await errands.recordNeeded(errand.id, { at: now, note: cut(answer.reason) })),
  )
}

/**
 * The card of one Errand that reached the owner without it: one `factory-errand` call with `want: words` (nothing is judged),
 * outside any transaction, under a key of its own. A call that comes to nothing costs a try; the Errand stays where it is.
 */
async function writeCard(deps: ErrandsDeps, { errand, issue }: CardlessErrand, pass: ErrandsPass): Promise<void> {
  const record = (written: Parameters<typeof withScreenCard>[1]) =>
    deps.uow.run(async ({ errands }) => {
      const fresh = await errands.lockErrand(errand.id)
      if (!fresh || fresh.doneAt) return ok(false)
      return ok(await errands.recordCard(errand.id, withScreenCard(fresh.card ?? null, written), deps.clock.now()))
    })
  const given = errand.card ?? null
  if (missingOf(given).length === 0) {
    await record(undefined)
    return
  }
  const fields = errandScreenFields(errand)
  const card = fieldsOf(given)
  const answered = await deps.agw.run(
    'errandScreen',
    {
      errand: {
        ...fields,
        summary: scrub(fields.summary).slice(0, 500),
        detail: fields.detail === null ? null : scrub(fields.detail).slice(0, 8000),
        command: fields.command === null ? null : scrub(fields.command).slice(0, 2000),
      },
      issue: issue
        ? { ...issue, title: scrub(issue.title).slice(0, 1000) }
        : {
            id: errand.id,
            repo: repoOfSource(errand.source),
            title: scrub(errand.summary).slice(0, 1000),
            kind: 'request',
          },
      want: 'words',
      ...(card ? { card } : {}),
    },
    WORKFLOWS.errandScreen.key(errand.id, 'words', (errand.cardTries ?? 0) + 1),
  )
  const answer = answered.ok ? answered.value : null
  if (answer?.missing === undefined) {
    const why = answered.ok ? 'the workflow answered no card' : `${answered.error.kind}: ${answered.error.detail}`
    pass.problems.push(`${errand.id}: its card: ${why}`.slice(0, 300))
    await deps.uow.run(async ({ errands }) => ok(await errands.failCard(errand.id)))
    return
  }
  const done = await record(answer.card)
  if (done.ok && done.value) pass.cards++
}

/**
 * One pass of the `errands` loop over the open standalone Errands (requests no Issue raised), oldest first. A pass never
 * calls a port inside a transaction: the Errands are read and committed, each check or look runs outside one, and each
 * outcome is recorded in a transaction of its own that finds the Errand open or does nothing.
 *
 * - past its expiry: closed `expired` (an Errand with no check and no expiry of its own got 7 days at intake);
 * - with a `doneWhen`: it runs (30 s, 20 a pass); exit 0 closes it `not_needed`, exit 1..125 keeps it;
 * - with a check and no `doneWhen`: the check runs; exit 0 keeps it, exit 1..125 closes it `not_needed` with the output once
 *   the check has exited 0 before (until then the exit marks it broken), a check that could not run (missing command,
 *   timeout, signal) leaves it open with a note; a bare reachability probe is read the other way (passing closes it);
 * - with no check, after a day and again every day: the `factory-errand-needed` workflow reads the request and what the
 *   factory holds about the source's other requests; only a `not_needed` with a reason closes it (5 looks a pass).
 *
 * Then, over every open Errand that reached the owner, an Issue's too: the card of one that has none (`writeCard`, 5 a pass).
 *
 * Every closure shows once in the "Errands closed without you" band of the next `since` read.
 */
export async function errandsPass(deps: ErrandsDeps): Out<ErrandsPass> {
  const now = deps.clock.now()
  const read = await deps.uow.run(async ({ errands }) =>
    ok(
      await errands.requests({
        closedSince: new Date(now.getTime() - EVIDENCE_DAYS * 86_400_000),
        limit: READ_LIMIT,
      }),
    ),
  )
  if (!read.ok) return read
  const all = read.value
  const open = all.filter((errand) => errand.doneAt === null)
  const pass: ErrandsPass = {
    looked: open.length,
    expired: 0,
    checkedOut: 0,
    judgedOut: 0,
    kept: 0,
    unrunnable: 0,
    looks: 0,
    cards: 0,
    problems: [],
  }
  let checks = 0
  let looks = 0
  for (const errand of open) {
    if (errand.expiresAt !== null && errand.expiresAt.getTime() <= now.getTime()) {
      if (
        await close(
          deps,
          errand,
          'expired',
          'loop',
          `it ran past ${errand.expiresAt.toISOString().slice(0, 10)} unanswered`,
        )
      ) {
        pass.expired++
      }
      continue
    }
    if (probeOf(errand) !== null) {
      if (checks >= CHECKS_PER_PASS) continue
      checks++
      await runCheck(deps, errand, pass)
      continue
    }
    const due =
      now.getTime() - errand.raisedAt.getTime() >= NEEDED_AFTER_MS &&
      (errand.neededAt === null || now.getTime() - errand.neededAt.getTime() >= NEEDED_AFTER_MS)
    // a notice of a monitor down ends by the monitor's own `up`, not by a look
    if (!due || looks >= NEEDED_PER_PASS || errand.source === MONITOR_NOTICE_SOURCE) continue
    looks++
    await lookAt(deps, errand, all, pass)
  }
  const cardless = await deps.uow.run(async ({ errands }) =>
    ok(await errands.cardlessErrands({ limit: CARDS_PER_PASS, tries: CARD_TRIES })),
  )
  if (!cardless.ok) return cardless
  for (const next of cardless.value) await writeCard(deps, next, pass)
  return ok(pass)
}

export const errandsSummary = (pass: ErrandsPass): string =>
  `${pass.looked} open requests: ${pass.expired} expired, ${pass.checkedOut} closed by their check, ${pass.judgedOut} by the still-needed look, ${pass.cards} cards written, ${pass.kept} kept by a check, ${pass.unrunnable} checks could not run${
    pass.problems.length ? `: ${pass.problems.slice(0, 3).map(problemText).join(' | ')}` : ''
  }`

/** The errands loop: its cadence, whether a change kicks it, and its limit for one pass. */
export const ERRANDS_LOOP = declareLoop({
  name: 'errands',
  fixedMs: 3_600_000,
})

/**
 * The open requests for the owner's hands (no Issue): each one's check runs, the expired close, and one with no check is read
 * once a day by `factory-errand-needed`. Interval only: a new request waits for the next pass.
 */
export const errandsLoop = (wiring: LoopWiring, deps: ErrandsDeps): LoopSpec =>
  passLoop(wiring, {
    loop: ERRANDS_LOOP,
    pass: () => errandsPass(deps),
    problems: (pass) => pass.problems,
    summary: errandsSummary,
  })
