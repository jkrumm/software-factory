import { expect, test } from 'bun:test'
import { type StewardAnswer, TriageAnswer as TriageAnswerSchema, type TriageAnswer } from '@software-factory/contract'
import { type CallPolicy, type CallRow, planCall } from '../../src/domains/planning/calls.ts'
import { checkSettle, settleRequest, settleRule, type SettlingFacts } from '../../src/domains/planning/settle.ts'
import {
  checkAnswer,
  decideStall,
  DEFAULT_STEWARD_RULES,
  decideIdle,
  readIdleHistory,
  REVISE_NOTE,
  IDLE_NOTE,
  type IdleFacts,
  type StallFacts,
  stallRequest,
} from '../../src/domains/planning/stall.ts'
import type { IssueId } from '../../src/kernel/ids.ts'

const NOW = new Date('2026-11-07T12:00:00Z')
const id = (n: number) => `issue_${n}` as IssueId

const stall = (over: Partial<StallFacts> = {}): StallFacts => ({
  issue: id(12),
  repo: 'app',
  title: 'Fix the checkout total',
  kind: 'bug',
  cause: 'blocked',
  detail: 'waiting for the staging database',
  since: 9,
  version: 9,
  stalledAt: new Date(NOW.getTime() - 10 * 60_000),
  attempt: 1,
  restarts: 0,
  regressions: 0,
  stewardWakes: 0,
  requeues: 0,
  episode: 0,
  backoffs: 0,
  ladderSpent: false,
  notes: [],
  history: [],
  windowOpen: null,
  ...over,
})

const rules = DEFAULT_STEWARD_RULES

test('a young stall is left alone: the lead’s next turn may end it', () => {
  const young = stall({ cause: 'wall', stalledAt: new Date(NOW.getTime() - 30_000), windowOpen: true })
  expect(decideStall(young, NOW, rules)).toMatchObject({ kind: 'wait' })
})

test('a wall is woken when the window is open or unknown, and moved to another account while it is closed', () => {
  expect(decideStall(stall({ cause: 'wall', windowOpen: true }), NOW, rules)).toMatchObject({ kind: 'wake' })
  expect(decideStall(stall({ cause: 'wall', windowOpen: null }), NOW, rules)).toMatchObject({ kind: 'wake' })
  expect(decideStall(stall({ cause: 'wall', windowOpen: false }), NOW, rules)).toEqual({ kind: 'move' })
})

test('a note that arrived while it waited is delivered: a wake, or a requeue for a lead that is gone', () => {
  const notes = ['the vendor answered']
  expect(decideStall(stall({ notes }), NOW, rules)).toMatchObject({ kind: 'wake' })
  expect(decideStall(stall({ cause: 'regressed', notes }), NOW, rules)).toMatchObject({ kind: 'wake' })
  expect(decideStall(stall({ cause: 'lead_gone', notes }), NOW, rules)).toMatchObject({ kind: 'requeue' })
  // even a wall still closed: the note is news
  expect(decideStall(stall({ cause: 'wall', windowOpen: false, notes }), NOW, rules)).toMatchObject({ kind: 'wake' })
})

test('a lost lead with no note is asked for its first hour, then requeued by rule whatever the asks said', () => {
  const lost = (minutes: number) => stall({ cause: 'lead_gone', stalledAt: new Date(NOW.getTime() - minutes * 60_000) })
  expect(decideStall(lost(30), NOW, rules)).toEqual({ kind: 'ask' })
  expect(decideStall(lost(61), NOW, rules)).toMatchObject({
    kind: 'requeue',
    detail: expect.stringContaining('the lead was lost'),
  })
})

test('an unreported stop is woken twice per attempt, then asked about', () => {
  expect(decideStall(stall({ cause: 'unreported', stewardWakes: 0 }), NOW, rules)).toMatchObject({ kind: 'wake' })
  expect(decideStall(stall({ cause: 'unreported', stewardWakes: 1 }), NOW, rules)).toMatchObject({ kind: 'wake' })
  expect(decideStall(stall({ cause: 'unreported', stewardWakes: 2 }), NOW, rules)).toEqual({ kind: 'ask' })
})

test('a lost lead is requeued three times in all, then the steward stops: no requeue by rule, no ask', () => {
  const lost = (minutes: number, over: Partial<StallFacts> = {}) =>
    stall({
      cause: 'lead_gone',
      detail: 'the lead was gone 3 times: git fetch failed\nstack',
      stalledAt: new Date(NOW.getTime() - minutes * 60_000),
      ...over,
    })
  expect(decideStall(lost(61, { restarts: 2, requeues: 0 }), NOW, rules)).toMatchObject({ kind: 'requeue' })
  for (const minutes of [30, 61, 600]) {
    expect(decideStall(lost(minutes, { restarts: 2, requeues: 1 }), NOW, rules)).toEqual({
      kind: 'stop',
      detail: 'git fetch failed',
    })
  }
  expect(decideStall(lost(61, { restarts: 0, requeues: 3 }), NOW, rules)).toMatchObject({ kind: 'stop' })
})

test('an owner note at the cap requeues once, and the next loss stops again', () => {
  const notes = ['the fix landed']
  const capped = { cause: 'lead_gone', restarts: 2, requeues: 1 } as const
  expect(decideStall(stall({ ...capped, notes }), NOW, rules)).toMatchObject({ kind: 'requeue' })
  // that requeue counts: the next loss, with no new note, is at the cap again
  expect(decideStall(stall({ ...capped, requeues: 2 }), NOW, rules)).toMatchObject({ kind: 'stop' })
})

test('the cap is for a lost lead only: a stall of another cause is not stopped by it', () => {
  expect(decideStall(stall({ cause: 'blocked', restarts: 2, requeues: 3 }), NOW, rules)).toEqual({ kind: 'ask' })
})

test('the stalls the rules cannot read are asked: blocked, lead_gone with no news, regressed', () => {
  for (const cause of ['blocked', 'lead_gone', 'regressed'] as const) {
    expect(decideStall(stall({ cause }), NOW, rules)).toEqual({ kind: 'ask' })
  }
})

test('the request is cut to the workflow’s limits and scrubbed by the caller’s cleaner', () => {
  const request = stallRequest(
    stall({ detail: 'x'.repeat(5_000), notes: Array.from({ length: 30 }, (_, i) => `note ${i} token=hunter2hunter2`) }),
    NOW,
    (text) => text.replace(/hunter2hunter2/g, '[redacted]'),
  )
  expect(request.detail).toHaveLength(4_000)
  expect(request.notes).toHaveLength(20)
  expect(request.notes.at(-1)).toBe('note 29 token=[redacted]')
  expect(request).toMatchObject({ issue: 'issue_12', stalledMinutes: 10, cause: 'blocked' })
})

const answer = (over: Partial<StewardAnswer>): StewardAnswer => ({
  action: 'wake',
  note: '',
  reason: 'the cause is gone',
  ...over,
})

const ERRAND = {
  summary: 'Renew the signing certificate in the developer portal',
  need: 'hands' as const,
  command: "open 'https://example.com/certificates'",
  check: 'make cert-expired',
}

test('an answer is held to the stall: requeue ends only lead_gone, every other action every other stall', () => {
  expect(checkAnswer({ cause: 'blocked' }, answer({ action: 'wake', note: ' hello ' }))).toEqual({
    kind: 'wake',
    note: 'hello',
    reason: 'the cause is gone',
    checked: null,
  })
  expect(checkAnswer({ cause: 'lead_gone' }, answer({ action: 'requeue' }))).toMatchObject({
    kind: 'requeue',
    note: null,
  })
  expect(checkAnswer({ cause: 'blocked' }, answer({ action: 'requeue' }))).toMatchObject({ kind: 'none' })
  for (const action of ['wake', 'backoff', 'drop', 'errand', 'raise_decision'] as const) {
    expect(checkAnswer({ cause: 'lead_gone' }, answer({ action, errand: ERRAND }))).toMatchObject({
      kind: 'none',
      why: expect.stringContaining('requeue'),
    })
  }
  expect(checkAnswer({ cause: 'blocked' }, answer({ action: 'none' }))).toMatchObject({ kind: 'none' })
  expect(checkAnswer({ cause: 'blocked' }, answer({ action: 'drop' }))).toMatchObject({ kind: 'drop' })
  expect(checkAnswer({ cause: 'blocked' }, answer({ action: 'errand', errand: ERRAND }))).toMatchObject({
    kind: 'errand',
    errand: ERRAND,
  })
  expect(checkAnswer({ cause: 'blocked' }, answer({ action: 'errand' }))).toMatchObject({ kind: 'none' })
})

test('an older workflow’s raise_decision is a backoff: no stall asks the owner', () => {
  expect(checkAnswer({ cause: 'blocked' }, answer({ action: 'raise_decision' }))).toMatchObject({ kind: 'backoff' })
})

// ---- calls ---------------------------------------------------------------------------------------------------------

const policy: CallPolicy = { maxRounds: 3, retryMs: 10 * 60_000, leaseMs: 35 * 60_000 }
const row = (round: number, over: Partial<CallRow> = {}): CallRow => ({
  key: `steward:issue_12:9:${round}`,
  loop: 'steward',
  scope: id(12),
  subject: 'wait:9',
  round,
  claimedAt: new Date(NOW.getTime() - 60 * 60_000),
  leaseUntil: new Date(NOW.getTime() - 25 * 60_000),
  outcome: 'failed',
  answer: null,
  detail: 'gone',
  finishedAt: new Date(NOW.getTime() - 59 * 60_000),
  ...over,
})

test('a subject with no round is claimed as round one', () => {
  expect(planCall([], NOW, policy)).toEqual({ kind: 'claim', round: 1 })
})

test('an answered round is reused, whatever came after', () => {
  const answered = row(1, { outcome: 'answered', answer: { action: 'wake' } })
  expect(planCall([answered, row(2)], NOW, policy)).toEqual({ kind: 'answered', row: answered })
})

test('a round in flight is left to its call until its lease lapses, then it is retaken', () => {
  const flying = row(1, {
    outcome: null,
    finishedAt: null,
    claimedAt: NOW,
    leaseUntil: new Date(NOW.getTime() + 1_000),
  })
  expect(planCall([flying], NOW, policy)).toEqual({ kind: 'in_flight' })
  // a lapsed lease is a call the server stopped under: asked again under its own key, not as a round of its own
  const lapsed = { ...flying, leaseUntil: new Date(NOW.getTime() - 20 * 60_000) }
  expect(planCall([lapsed], NOW, policy)).toEqual({ kind: 'retake', row: lapsed })
})

test('a round that came to nothing is retried after the wait, and the rounds run out', () => {
  const recent = row(1, { finishedAt: new Date(NOW.getTime() - 60_000) })
  expect(planCall([recent], NOW, policy)).toEqual({
    kind: 'backoff',
    until: new Date(NOW.getTime() - 60_000 + 600_000),
  })
  expect(planCall([row(1)], NOW, policy)).toEqual({ kind: 'claim', round: 2 })
  expect(planCall([row(1), row(2), row(3)], NOW, policy)).toEqual({ kind: 'exhausted', rounds: 3 })
})

// ---- settling ------------------------------------------------------------------------------------------------------

const settling = (over: Partial<SettlingFacts> = {}): SettlingFacts => ({
  issue: id(20),
  repo: 'app',
  title: 'Show the coupon',
  kind: 'feature',
  origin: 'you',
  filedAt: NOW,
  fromAlert: false,
  statedEdges: false,
  text: '',
  prio: 0,
  ...over,
})
const shown = [
  { id: id(12), title: 'Fix the checkout total', kind: 'bug', state: 'working' },
  { id: id(15), title: 'Add a dark theme', kind: 'feature', state: 'queued' },
]

test('settle by rule when nothing is to be asked: an incident, an alert’s Issue, nothing else open', () => {
  expect(settleRule(settling({ kind: 'incident' }), shown)).toBe('now')
  expect(settleRule(settling({ fromAlert: true, kind: 'bug' }), shown)).toBe('now')
  expect(settleRule(settling({ origin: 'github' }), [])).toBe('now')
})

test('triage adds no edge: every other Issue is asked for its size alone, shown no Issue to wait for', () => {
  expect(settleRule(settling({ origin: 'github' }), shown)).toBe('size')
  expect(settleRule(settling(), shown)).toBe('size')
  // an owner's or an agent's request is asked even with nothing open beside it: its kind may be refined
  expect(settleRule(settling(), [])).toBe('size')
  expect(settleRule(settling({ origin: 'factory' }), [])).toBe('size')
  expect(settleRule(settling({ statedEdges: true }), shown)).toBe('size')
  expect(settleRule(settling({ statedEdges: true, origin: 'github' }), [])).toBe('size')
  expect(settleRule(settling({ statedEdges: true, kind: 'incident' }), shown)).toBe('now')
  expect(settleRule(settling({ statedEdges: true, fromAlert: true }), shown)).toBe('now')
})

test('a size answer takes the size and kind, never an edge', () => {
  const answer: TriageAnswer = {
    amend: null,
    after: ['issue_12', 'issue_99', 'issue_12'],
    kind: 'docs',
    size: 'small',
    checkpoint: 'spec',
    reason: 'three file edits',
  }
  expect(checkSettle(settling({ statedEdges: true }), answer)).toEqual({
    ok: true,
    reason: 'three file edits',
    refinement: { kind: 'docs', size: 'small' },
  })
  // an edge the answer names is not read
  expect(checkSettle(settling(), answer)).toEqual({
    ok: true,
    reason: 'three file edits',
    refinement: { kind: 'docs', size: 'small' },
  })
})

const triaged = (over: Partial<TriageAnswer>): TriageAnswer => ({
  amend: null,
  after: [],
  kind: null,
  size: null,
  reason: 'builds on it',
  ...over,
})

test('a settle answer that amends an Issue is refused', () => {
  expect(checkSettle(settling(), triaged({ amend: 'issue_12' }))).toMatchObject({ ok: false })
})

test('a kind is refined only for an owner or agent request, and only to a different feature, bug, chore or docs', () => {
  const kindOf = (facts: Partial<SettlingFacts>, kind: TriageAnswer['kind']) => {
    const checked = checkSettle(settling(facts), triaged({ kind }))
    return checked.ok ? checked.refinement.kind : 'refused'
  }
  expect(kindOf({}, 'docs')).toBe('docs')
  expect(kindOf({ origin: 'factory' }, 'bug')).toBe('bug')
  expect(kindOf({}, 'feature')).toBeUndefined()
  expect(kindOf({}, null)).toBeUndefined()
  expect(kindOf({}, 'incident')).toBeUndefined()
  expect(kindOf({ origin: 'github' }, 'docs')).toBeUndefined()
  expect(kindOf({ fromAlert: true, kind: 'bug' }, 'docs')).toBeUndefined()
  expect(kindOf({ kind: 'incident' }, 'docs')).toBeUndefined()
})

test('a settle answer with neither after nor checkpoint parses and settles as before; after: [] still parses', () => {
  const bare = TriageAnswerSchema.parse({ amend: null, kind: 'docs', size: 'small', reason: 'a doc fix' })
  expect(checkSettle(settling(), bare)).toEqual({
    ok: true,
    reason: 'a doc fix',
    refinement: { kind: 'docs', size: 'small' },
  })
  expect(TriageAnswerSchema.parse({ ...bare, after: [] }).after).toEqual([])
  for (const after of [['not an id', 'x'.repeat(3)], null, 'issue_12', 7]) {
    expect(TriageAnswerSchema.parse({ ...bare, after })).toMatchObject({ kind: 'docs' })
  }
})

test("triage's Spec flag is not applied: a settle answer that carries it refines no checkpoint", () => {
  const checked = checkSettle(settling(), triaged({ checkpoint: 'spec', size: 'large' }))
  expect(checked).toEqual({ ok: true, reason: 'builds on it', refinement: { kind: undefined, size: 'large' } })
})

test('the settle request shows at most 40 open Issues, cleaned, and the Issue’s own words', () => {
  const many = Array.from({ length: 60 }, (_, i) => ({
    id: id(100 + i),
    title: `Issue ${i} secret=abcd1234`,
    kind: 'bug',
    state: 'queued',
  }))
  const request = settleRequest(settling({ text: 'api_key=abcdefgh' }), many, (t) => t.replace(/abcd\w+/g, '[x]'))
  expect(request.candidates).toHaveLength(40)
  expect(request.candidates[0]?.title).toBe('Issue 0 secret=[x]')
  expect(request.issue).toMatchObject({ id: 'issue_20', text: 'api_key=[x]' })
})

const idle = (over: Partial<IdleFacts> = {}): IdleFacts => ({
  idleSince: new Date(NOW.getTime() - 30 * 60_000),
  quietSince: new Date(NOW.getTime() - 30 * 60_000),
  wakes: 0,
  unheard: 0,
  lastEvent: 'v7 regressed: the probe failed',
  background: false,
  inMergeLine: false,
  verdictAt: null,
  attempt: 1,
  pendingRevision: null,
  ...over,
})

test('a lead quiet for less than the threshold is left alone', () => {
  const young = idle({
    idleSince: new Date(NOW.getTime() - 5 * 60_000),
    quietSince: new Date(NOW.getTime() - 5 * 60_000),
  })
  expect(decideIdle(young, NOW, rules)).toMatchObject({ kind: 'wait' })
})

test('a quiet lead is woken with a note naming the last event, twice per attempt, then the workflow is asked', () => {
  const first = decideIdle(idle(), NOW, rules)
  expect(first).toMatchObject({ kind: 'wake' })
  if (first.kind !== 'wake') throw new Error('unreachable')
  expect(first.detail).toStartWith(IDLE_NOTE)
  expect(first.detail).toContain('30 minute(s)')
  expect(first.detail).toContain('v7 regressed: the probe failed')
  expect(first.detail).toContain('background tasks')
  expect(decideIdle(idle({ wakes: 1 }), NOW, rules)).toMatchObject({ kind: 'wake' })
  expect(decideIdle(idle({ wakes: 2 }), NOW, rules)).toEqual({ kind: 'ask' })
})

test('a lead waiting on background work is nudged only past the longer threshold, and told so', () => {
  const waiting = (minutes: number, over: Partial<IdleFacts> = {}) =>
    idle({
      background: true,
      idleSince: new Date(NOW.getTime() - minutes * 60_000),
      quietSince: new Date(NOW.getTime() - minutes * 60_000),
      ...over,
    })
  // 67 minutes is the longest wait on an implementer the burn-in measured
  expect(decideIdle(waiting(67), NOW, rules)).toMatchObject({ kind: 'wait' })
  const late = decideIdle(waiting(95), NOW, rules)
  expect(late).toMatchObject({ kind: 'wake' })
  if (late.kind !== 'wake') throw new Error('unreachable')
  expect(late.detail).toContain('background work still running')
  // the second wake waits another background threshold, not the short one
  expect(
    decideIdle(waiting(95, { wakes: 1, quietSince: new Date(NOW.getTime() - 30 * 60_000) }), NOW, rules),
  ).toMatchObject({
    kind: 'wait',
  })
})

test('the next wake waits another threshold from the last one', () => {
  const justWoken = idle({ wakes: 1, quietSince: new Date(NOW.getTime() - 60_000) })
  expect(decideIdle(justWoken, NOW, rules)).toMatchObject({ kind: 'wait' })
  expect(decideIdle(idle({ wakes: 2, quietSince: new Date(NOW.getTime() - 60_000) }), NOW, rules)).toMatchObject({
    kind: 'wait',
  })
})

const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000)
const record = (version: number, kind: string, minutes: number, payload: unknown = {}, actor = 'owner') => ({
  version,
  kind,
  actor,
  payload,
  at: minutesAgo(minutes),
})

test('a verdict followed by 25 minutes of silence produces no idle nudge; after the grace the usual one comes', () => {
  // the lead has been quiet for 25 minutes since it heard the verdict
  const heard = idle({ idleSince: minutesAgo(25), quietSince: minutesAgo(25), verdictAt: minutesAgo(25) })
  expect(decideIdle(heard, NOW, rules)).toMatchObject({ kind: 'wait' })
  const later = idle({ idleSince: minutesAgo(31), quietSince: minutesAgo(31), verdictAt: minutesAgo(31) })
  expect(decideIdle(later, NOW, rules)).toMatchObject({ kind: 'wake' })
})

test('the idle clock starts at the last news the lead heard, not at an older turn end', () => {
  const history = readIdleHistory(
    [
      record(2, 'admitted', 200),
      record(5, 'submitted', 100, { attempt: 1, artifact: { id: 'artifact_1' } }, 'lead'),
      record(6, 'noted', 24),
      record(7, 'verdict_given', 24, { artifact: 'artifact_1', verdict: 'looks_good' }),
      record(8, 'noted', 4, { text: `${IDLE_NOTE} for 9 minute(s)` }, 'steward'),
    ],
    2,
  )
  expect(history.newsAt).toEqual(minutesAgo(24))
  expect(history.verdictAt).toEqual(minutesAgo(24))
  expect(history.pendingRevision).toBeNull()
  // the events of an earlier attempt are not news
  expect(readIdleHistory([record(3, 'verdict_given', 5, { artifact: 'a', verdict: 'changes' })], 4)).toEqual({
    newsAt: null,
    verdictAt: null,
    pendingRevision: null,
  })
})

test('a changes verdict with no revision after 60 minutes idle produces the specific revise note, once', () => {
  const verdict = record(7, 'verdict_given', 70, { artifact: 'artifact_1', verdict: 'changes' })
  const owed = readIdleHistory([record(2, 'admitted', 300), verdict], 2)
  expect(owed.pendingRevision).toMatchObject({ artifact: 'artifact_1', version: 7, noted: false })
  const facts = (minutes: number, pendingRevision = owed.pendingRevision) =>
    idle({
      idleSince: minutesAgo(minutes),
      quietSince: minutesAgo(minutes),
      verdictAt: owed.verdictAt,
      pendingRevision,
    })
  // 40 minutes idle: past the verdict grace and the generic threshold, yet the generic nudge is held back for the revise note
  expect(decideIdle(facts(40), NOW, rules)).toMatchObject({ kind: 'wait' })
  const note = decideIdle(facts(61), NOW, rules)
  if (note.kind !== 'wake') throw new Error('unreachable')
  expect(note.detail).toStartWith(REVISE_NOTE)
  expect(note.detail).not.toStartWith(IDLE_NOTE)
  expect(note.detail).toContain('factory artifact revise artifact_1')
  expect(note.revise).toEqual({ artifact: 'artifact_1', version: 7 })

  // once told, the pending revision no longer holds the generic nudge back, and the note is not sent again
  const told = readIdleHistory(
    [record(2, 'admitted', 300), verdict, record(9, 'noted', 5, { text: note.detail }, 'steward')],
    2,
  )
  expect(told.pendingRevision?.noted).toBe(true)
  const again = decideIdle(facts(61, told.pendingRevision), NOW, rules)
  expect(again).toMatchObject({ kind: 'wake' })
  if (again.kind === 'wake') expect(again.revise).toBeUndefined()

  // a revision submitted after the verdict clears it
  const revised = readIdleHistory(
    [
      record(2, 'admitted', 300),
      verdict,
      record(8, 'submitted', 65, { attempt: 1, artifact: { id: 'artifact_1' } }, 'lead'),
    ],
    2,
  )
  expect(revised.pendingRevision).toBeNull()
  // a verdict of looks_good owes none
  expect(
    readIdleHistory([record(7, 'verdict_given', 70, { artifact: 'artifact_1', verdict: 'with_notes' })], 2)
      .pendingRevision,
  ).toBeNull()
})

test('a lead idle for over an hour whose notes brought no turn is stalled, not asked about again', () => {
  const deaf = (over: Partial<IdleFacts> = {}) =>
    idle({ idleSince: new Date(NOW.getTime() - 61 * 60_000), wakes: 3, unheard: 3, ...over })
  expect(decideIdle(deaf(), NOW, rules)).toMatchObject({ kind: 'stall' })
  // under an hour, waiting on its own work, or heard: the usual rules hold
  expect(decideIdle(deaf({ idleSince: new Date(NOW.getTime() - 50 * 60_000) }), NOW, rules).kind).not.toBe('stall')
  expect(decideIdle(deaf({ background: true }), NOW, rules).kind).not.toBe('stall')
  expect(decideIdle(deaf({ unheard: 0 }), NOW, rules)).toEqual({ kind: 'ask' })
})
