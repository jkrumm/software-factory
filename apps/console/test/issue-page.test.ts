import { expect, test } from 'bun:test'
import type { ChainNode, ReadIssueDetail } from '@software-factory/contract'
import {
  activityGroups,
  attemptSeries,
  cacheShare,
  chainAround,
  checkPassed,
  checkpointTally,
  kindOf,
  lozengeStateOf,
  descriptions,
  headerSummary,
  milestones,
  optionChips,
  regressionCount,
  SESSION_TONES,
  shipStatus,
  shownLine,
  sizeLetter,
  milestoneActivity,
  milestoneLines,
  workedWords,
  TAB_KEYS,
  defaultTab,
  tabOrder,
  TAB_LABEL,
  tabCounts,
  tabOf,
  dollars,
  tokensCounted,
  toolCallsCounted,
  triageAt,
  waitedWords,
  waitingOnYou,
} from '../src/lib/issue-page.ts'

type Line = ReadIssueDetail['timeline'][number]
type Session = ReadIssueDetail['sessions'][number]
type Ship = ReadIssueDetail['shipping'][number]

const tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

const line = (at: Date, kind: string, text: string, session: string | null = null): Line => ({
  at: at.toISOString(),
  kind,
  text,
  session,
})

const session = (id: string, over: Partial<Session['insights']> = {}): Session =>
  ({
    id,
    insights: {
      startedAt: '2026-01-01T00:00:00Z',
      endedAt: null,
      elapsedMs: 0,
      workingMs: 0,
      turns: 0,
      toolCalls: null,
      subagents: 0,
      tokens,
      models: [],
      cost: null,
      windowPoints: null,
      attempts: 1,
      partial: false,
      ...over,
    },
  }) as Session

const ship = (over: Partial<Ship> = {}, watch: Ship['watch'] = null): Ship => ({
  at: '2026-01-01T00:00:00Z',
  attempt: 1,
  result: 'accepted',
  detail: null,
  commits: [],
  review: { present: true, note: null },
  acceptance: null,
  decided: [],
  idea: [],
  watch,
  checks: [],
  ...over,
})

const watch = (answer: 'passed' | 'regressed' | 'ended' | null): NonNullable<Ship['watch']> => ({
  startedAt: '2026-01-01T00:00:00Z',
  windowMs: 60_000,
  answer,
  answeredAt: answer === null ? null : '2026-01-01T00:01:00Z',
})

const node = (id: string, title: string): ChainNode => ({
  id,
  kind: 'issue',
  repo: null,
  title,
  short: title,
  state: 'queued',
  stands: { count: 'notStarted', reason: 'the accounts' },
  planned: null,
  issueKind: 'feature',
  since: null,
  waitReason: null,
  notBefore: null,
  seat: null,
})

// local-time dates so the clock words are the same in any zone
const at = (day: number, h: number, m: number, s = 0) => new Date(2026, 10, day, h, m, s)

test('the tabs read Its way, Overview, History, Evidence and Asks, and the old values still name them', () => {
  expect(TAB_KEYS.map((key) => TAB_LABEL[key])).toEqual(['Its way', 'Overview', 'History', 'Evidence', 'Asks'])
  expect(tabOf('activity')).toBe('activity')
  expect(tabOf('checkpoints')).toBe('checkpoints')
})

test('a tab value is one of the five, else none', () => {
  expect(TAB_KEYS.map(tabOf)).toEqual([...TAB_KEYS])
  expect(tabOf('nope')).toBeUndefined()
  expect(tabOf(undefined)).toBeUndefined()
  expect(tabOf(3)).toBeUndefined()
  expect(Object.keys(TAB_LABEL)).toEqual([...TAB_KEYS])
})

test('a closed Issue shows a known outcome, otherwise Closed; an open one the count it stands in', () => {
  expect(lozengeStateOf({ state: 'closed', outcome: 'done', stands: null })).toBe('done')
  expect(lozengeStateOf({ state: 'closed', outcome: 'healed', stands: null })).toBe('healed')
  expect(lozengeStateOf({ state: 'closed', outcome: 'weird', stands: null })).toBe('closed')
  expect(lozengeStateOf({ state: 'closed', outcome: null, stands: null })).toBe('closed')
  expect(lozengeStateOf({ state: 'working', outcome: 'done', stands: { count: 'inWork', reason: 'running' } })).toBe(
    'running',
  )
  expect(lozengeStateOf({ state: 'waiting', outcome: null, stands: { count: 'inWork', reason: 'on you' } })).toBe(
    'inWork',
  )
  expect(lozengeStateOf({ state: 'queued', outcome: null, stands: { count: 'notStarted', reason: 'red line' } })).toBe(
    'notStarted',
  )
})

test('only the five kinds are kinds', () => {
  expect(kindOf('bug')).toBe('bug')
  expect(kindOf('docs')).toBe('docs')
  expect(kindOf('epic')).toBeNull()
  expect(kindOf(null)).toBeNull()
})

test('an empty timeline has no groups', () => {
  expect(activityGroups({ timeline: [], sessions: [], now: 0, closed: false })).toEqual([])
})

test('lines before any attempt form their own group, then one group per attempt', () => {
  const sessions = [session('lead-1-1'), session('lead-1-2')]
  const timeline = [
    line(at(9, 10, 0), 'filed', 'Filed.'),
    line(at(9, 10, 1), 'lead_started', 'A lead started.', 'lead-1-1'),
    line(at(9, 10, 2), 'noted', 'A note.'),
    line(at(9, 10, 3), 'lead_gone', 'The lead ended.', 'lead-1-1'),
    line(at(9, 10, 4), 'lead_started', 'A lead started.', 'lead-1-2'),
  ]
  const groups = activityGroups({ timeline, sessions, now: at(9, 11, 0).getTime(), closed: true })
  expect(groups.map((g) => g.title)).toEqual(['Before the first attempt', 'Attempt 1', 'Attempt 2'])
  expect(groups.map((g) => g.steps.length)).toEqual([1, 3, 1])
  expect(new Set(groups.flatMap((g) => g.steps.map((s) => s.id))).size).toBe(5)
  expect(new Set(groups.map((g) => g.key)).size).toBe(3)
  expect(groups[0]?.steps[0]).toMatchObject({ kind: 'filed', label: 'Filed.', at: '9 Nov 10:00', durationMs: 60_000 })
})

test('one attempt only: the first line already belongs to it', () => {
  const groups = activityGroups({
    timeline: [line(at(9, 10, 0), 'lead_started', 'Started.', 'lead-1-1')],
    sessions: [session('lead-1-1')],
    now: 0,
    closed: true,
  })
  expect(groups.map((g) => g.title)).toEqual(['Attempt 1'])
})

test('the last step runs to now while open, and has no duration once closed', () => {
  const timeline = [line(at(9, 10, 0), 'filed', 'Filed.'), line(at(9, 10, 0, 30), 'admitted', 'Admitted.')]
  const now = at(9, 10, 5).getTime()
  const open = activityGroups({ timeline, sessions: [], now, closed: false })[0]?.steps
  expect(open?.map((s) => s.durationMs)).toEqual([30_000, 270_000])
  const closed = activityGroups({ timeline, sessions: [], now, closed: true })[0]?.steps
  expect(closed?.map((s) => s.durationMs)).toEqual([30_000, undefined])
})

test('a day change shows the date with the minute', () => {
  const timeline = [line(at(9, 23, 59, 30), 'filed', 'Filed.'), line(at(10, 0, 2, 5), 'admitted', 'Admitted.')]
  const steps = activityGroups({ timeline, sessions: [], now: 0, closed: true })[0]?.steps
  expect(steps?.map((s) => s.at)).toEqual(['9 Nov 23:59', '10 Nov 00:02'])
})

test('a stall or regression is failed, with the words after the colon as its detail', () => {
  const timeline = [
    line(at(9, 10, 0), 'stalled', 'Stalled: no output for 10 min'),
    line(at(9, 10, 1), 'regressed', 'Regressed.'),
    line(at(9, 10, 2), 'lead_gone', 'The lead ended: crashed'),
  ]
  const steps = activityGroups({ timeline, sessions: [], now: 0, closed: true })[0]?.steps ?? []
  expect(steps[0]).toMatchObject({ failed: true, detail: 'no output for 10 min' })
  expect(steps[1]?.failed).toBe(true)
  expect(steps[1]?.detail).toBeUndefined()
  expect(steps[2]?.failed).toBeUndefined()
  expect(steps[2]?.detail).toBeUndefined()
})

test('the series has one entry per session, oldest first', () => {
  const sessions = [
    session('a', { workingMs: 10, turns: 2, tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 } }),
    session('b', { workingMs: 20, turns: 5 }),
  ]
  expect(attemptSeries(sessions)).toEqual({
    labels: ['Attempt 1', 'Attempt 2'],
    workingMs: [10, 20],
    turns: [2, 5],
    tokensOut: [2, 0],
  })
  expect(attemptSeries([]).labels).toEqual([])
})

test('the cache share is the read share of the prompt, null with nothing counted', () => {
  expect(cacheShare(tokens)).toBeNull()
  expect(cacheShare({ input: 10, output: 99, cacheRead: 80, cacheWrite: 10 })).toBe(0.8)
  expect(cacheShare({ input: 0, output: 0, cacheRead: 0, cacheWrite: 5 })).toBe(0)
})

test('regressions count the timeline or the watches, whichever is more', () => {
  const regressed = line(at(9, 10, 0), 'regressed', 'Regressed.')
  expect(regressionCount({ timeline: [], shipping: [] })).toBe(0)
  expect(regressionCount({ timeline: [regressed, regressed], shipping: [ship({}, watch('regressed'))] })).toBe(2)
  expect(regressionCount({ timeline: [], shipping: [ship({}, watch('regressed')), ship({}, watch('passed'))] })).toBe(1)
})

test('the checkpoint tally counts what waits on the owner, never an evidence Report alone', () => {
  const evidence = { linked: false, verdict: null } as ReadIssueDetail['artifacts'][number]
  const tally = checkpointTally({
    asks: [{ status: 'open' }, { status: 'answered' }] as ReadIssueDetail['asks'],
    artifacts: [evidence, { linked: true, verdict: 'looks_good' }] as ReadIssueDetail['artifacts'],
    notes: [{}] as ReadIssueDetail['notes'],
    atOwner: { decisions: ['a1'], questions: [], review: null },
  })
  expect(tally).toEqual({ decisions: 2, artifacts: 2, notes: 1, open: 1 })
  expect(
    checkpointTally({
      asks: [],
      artifacts: [evidence],
      notes: [],
      atOwner: { decisions: [], questions: [], review: null },
    }).open,
  ).toBe(0)
  const held = { artifactId: 'c1', kind: 'concept', since: '2026-11-08T11:00:00.000Z' }
  expect(
    checkpointTally({ asks: [], artifacts: [], notes: [], atOwner: { decisions: [], questions: [], review: held } })
      .open,
  ).toBe(1)
})

test('a chain around a ref skips unknown nodes and puts open links first', () => {
  const nodes = [node('me', 'Me'), node('b1', 'Zeta'), node('b2', 'Alpha'), node('b3', 'Mid'), node('d1', 'Down')]
  const edges = [
    { from: 'me', to: 'b1', closed: false },
    { from: 'me', to: 'b2', closed: true },
    { from: 'me', to: 'b3', closed: false },
    { from: 'me', to: 'ghost', closed: false },
    { from: 'd1', to: 'me', closed: false },
    { from: 'ghost', to: 'me', closed: false },
  ]
  const { blockedBy, blocks } = chainAround({ chain: { nodes, edges }, ref: 'me' })
  expect(blockedBy.map((l) => [l.node.id, l.closed])).toEqual([
    ['b3', false],
    ['b1', false],
    ['b2', true],
  ])
  expect(blocks.map((l) => l.node.id)).toEqual(['d1'])
  expect(chainAround({ chain: { nodes, edges }, ref: 'nobody' })).toEqual({ blockedBy: [], blocks: [] })
})

test('tab counts: activity lines, evidence with ships, checkpoints without notes', () => {
  expect(
    tabCounts({
      timeline: [line(at(9, 1, 0), 'filed', 'x')],
      shipping: [ship()],
      evidence: [{}, {}] as ReadIssueDetail['evidence'],
      asks: [{ status: 'open' }] as ReadIssueDetail['asks'],
      artifacts: [{ verdict: null }, { verdict: null }] as ReadIssueDetail['artifacts'],
      notes: [{}, {}, {}] as ReadIssueDetail['notes'],
      atOwner: { decisions: [], questions: [], review: null },
    }),
  ).toEqual({ way: null, overview: null, activity: 1, evidence: 3, checkpoints: 3 })
})

test('a closed change opens on its way and lists it first; an open one opens on the overview', () => {
  expect([defaultTab(true), defaultTab(false)]).toEqual(['way', 'overview'])
  expect(tabOrder(true)).toEqual(['way', 'overview', 'activity', 'evidence', 'checkpoints'])
  expect(tabOrder(false)).toEqual(['overview', 'way', 'activity', 'evidence', 'checkpoints'])
})

test('a ship reads refused, regressed, passed, watching or shipped', () => {
  expect(shipStatus(ship({ result: 'refused', detail: 'no' }))).toEqual({ label: 'Refused', tone: 'bad' })
  expect(shipStatus(ship({}, watch('regressed')))).toEqual({ label: 'Regressed', tone: 'bad' })
  expect(shipStatus(ship({}, watch('passed')))).toEqual({ label: 'Passed', tone: 'good' })
  const missed = { acceptance: [{ status: 'not_met' as const, text: 'no header' }] }
  expect(shipStatus(ship(missed, watch('passed')))).toEqual({ label: 'Passed, 1 not met', tone: 'warn' })
  expect(shipStatus(ship({}, watch(null)))).toEqual({ label: 'Under watch', tone: 'warn' })
  expect(shipStatus(ship({}, watch('ended')))).toEqual({ label: 'Shipped', tone: 'neutral' })
  expect(shipStatus(ship())).toEqual({ label: 'Shipped', tone: 'neutral' })
})

const decision = (over: Partial<ReadIssueDetail['asks'][number]> = {}) =>
  ({
    id: 'a1',
    status: 'open',
    question: 'Warn or fail?',
    askedAt: '2026-11-08T10:00:00.000Z',
    ...over,
  }) as ReadIssueDetail['asks'][number]

const withHim = (over: Partial<ReadIssueDetail['atOwner']> = {}): ReadIssueDetail['atOwner'] => ({
  decisions: [],
  questions: [],
  review: null,
  ...over,
})

const concept = { artifactId: 'c1', kind: 'concept', since: '2026-11-08T11:00:00.000Z' }

const waits = (over: Partial<Parameters<typeof waitingOnYou>[0]> = {}) =>
  waitingOnYou({ state: 'working', asks: [], atOwner: withHim(), ...over })

test('the strip leads with the first Decision that is with him, and nothing waits on a closed Issue', () => {
  const asks = [decision({ id: 'a1' }), decision({ id: 'a2' })]
  const atOwner = withHim({ decisions: ['a2'] })
  expect(waits({ asks, atOwner })).toEqual({
    kind: 'decision',
    id: 'a2',
    what: 'Warn or fail?',
    action: 'Answer on Needs you',
    since: '2026-11-08T10:00:00.000Z',
  })
  expect(waits({ asks, atOwner, state: 'closed' })).toBeNull()
  // an open Decision the factory still has with its policy is not his yet
  expect(waits({ asks })).toBeNull()
})

test('the strip names the artifact a review holds for him', () => {
  expect(waits({ atOwner: withHim({ review: concept }) })).toEqual({
    kind: 'artifact',
    id: 'c1',
    what: 'Give your verdict on the Concept.',
    action: 'Open the Concept',
    since: '2026-11-08T11:00:00.000Z',
  })
})

const standing = (over: Partial<Parameters<typeof milestones>[0]> = {}) =>
  milestones({
    state: 'working',
    outcome: null,
    gate: false,
    createdAt: '2026-11-08T10:00:00.000Z',
    closedAt: null,
    timeline: [],
    shipping: [],
    triage: [{ origin: 'factory' }] as ReadIssueDetail['triage'],
    asks: [],
    atOwner: withHim(),
    ...over,
  })

const event = (hour: number, kind: string) => line(new Date(2026, 10, 8, hour), kind, kind)

test('the milestones mark the next one and leave out a submit nothing asks for', () => {
  const rows = standing({ timeline: [event(11, 'settled'), event(12, 'lead_started')] })
  expect(rows.map((row) => [row.label, row.mark])).toEqual([
    ['Filed by the factory', null],
    ['Triaged', null],
    ['Lead started', null],
    ['It ships', 'next'],
  ])
  expect(standing({ gate: true }).map((row) => row.label)).toEqual([
    'Filed by the factory',
    'It is triaged',
    'A lead starts',
    'It is submitted for review',
    'It ships',
  ])
})

test('a held artifact marks the submit as his, and a regression takes the ship back', () => {
  const rows = standing({
    state: 'waiting',
    atOwner: withHim({ review: concept }),
    timeline: [event(11, 'lead_started'), event(12, 'submitted')],
  })
  expect(rows.map((row) => [row.label, row.mark]).slice(-2)).toEqual([
    ['Concept submitted', 'you'],
    ['It ships', 'later'],
  ])
  const asked = standing({ asks: [decision()], atOwner: withHim({ decisions: ['a1'] }) })
  expect(asked.find((row) => row.mark === 'you')?.label).toBe('Decision asked')
  expect(asked.map((row) => row.mark)).not.toContain('next')
  const regressed = standing({ timeline: [event(11, 'lead_started'), event(12, 'shipped'), event(13, 'regressed')] })
  expect(regressed.map((row) => row.label).slice(-2)).toEqual(['Regressed', 'It ships again'])
  expect(regressed.map((row) => row.label)).toContain('Shipped')
  expect(regressed.at(-1)).toMatchObject({ mark: 'next', at: null })
})

test('a closed Issue has nothing to come, and one closed without a ship says how', () => {
  const shipped = standing({ state: 'closed', outcome: 'done', timeline: [event(12, 'shipped')] })
  expect(shipped.map((row) => row.key)).toEqual(['filed', 'shipped'])
  const dropped = standing({ state: 'closed', outcome: 'dropped', closedAt: '2026-11-08T13:00:00.000Z' })
  expect(dropped.map((row) => [row.label, row.mark])).toEqual([
    ['Filed by the factory', null],
    ['Closed: dropped', null],
  ])
})

test('the summary is left out where the chips or the strip say it', () => {
  const issue = { state: 'working' as const, asks: [], atOwner: withHim() }
  expect(headerSummary({ ...issue, summary: 'Running: a lead is on it.' })).toBeNull()
  expect(headerSummary({ ...issue, summary: 'Cancelled.' })).toBe('Cancelled.')
  expect(
    headerSummary({ ...issue, summary: 'Not started.', asks: [decision()], atOwner: withHim({ decisions: ['a1'] }) }),
  ).toBeNull()
})

test('a last ship whose watch regressed is a row, and what it is shows once', () => {
  // two ships, the later one's watch regressed: both counted, the ship row stands before the regression by date
  // local hours, as the events' own
  const clock = (hour: number, minute = 0) => new Date(2026, 10, 8, hour, minute).toISOString()
  const shipping = [
    ship({ at: clock(13) }, watch('passed')),
    ship({ at: clock(14) }, { ...watch('regressed'), answeredAt: clock(14, 5) }),
  ]
  const timeline = [event(11, 'settled'), event(12, 'lead_started')]
  expect(
    standing({ shipping, timeline })
      .map((row) => row.label)
      .slice(-4),
  ).toEqual(['Lead started', 'Shipped 2×', 'Regressed', 'It ships again'])
  const issue = {
    state: 'working' as const,
    asks: [],
    atOwner: withHim(),
    title: 'A probe',
    short: 'A probe',
    filedTitle: 'A probe',
    about: 'The job fails silently.',
  }
  expect(descriptions({ ...issue, summary: 'Running: a lead is on it.' })).toEqual({
    header: issue.about,
    overview: null,
  })
  expect(descriptions({ ...issue, summary: 'Cancelled.' })).toEqual({ header: 'Cancelled.', overview: issue.about })
  expect(waitedWords(2 * 3_600_000)).toBe('2 h')
})

test('History at rest leaves the agents steps out, with day and minute and no durations', () => {
  const timeline = [
    line(at(9, 10, 0), 'filed', 'Filed.'),
    line(at(9, 10, 1), 'admitted', 'A lead was admitted.'),
    line(at(9, 10, 2), 'lead_started', 'A lead started.'),
    line(at(9, 10, 3), 'seated', 'Seated.'),
    line(at(9, 10, 4), 'noted', 'A note.'),
    line(at(9, 10, 5), 'woken', 'Woken.'),
    line(at(9, 10, 6), 'lead_gone', 'The lead ended.'),
    line(at(10, 8, 7), 'stalled', 'Stalled: no output'),
  ]
  expect(milestoneLines(timeline).map((one) => one.kind)).toEqual(['filed', 'stalled'])
  const steps = milestoneActivity(timeline)
  expect(steps.map((step) => step.at)).toEqual(['9 Nov 10:00', '10 Nov 08:07'])
  expect(steps.every((step) => step.durationMs === undefined)).toBe(true)
  expect(steps.at(-1)).toMatchObject({ failed: true, detail: 'no output' })
  expect(
    tabCounts({ timeline, shipping: [], evidence: [], asks: [], artifacts: [], notes: [], atOwner: withHim() })
      .activity,
  ).toBe(2)
})

test('the fold says the work in one line, a dash for an uncounted cost', () => {
  expect(workedWords({ attempts: 1, active: '72 min', turns: 38, cost: '$2.41' })).toEqual([
    '1 attempt',
    '72 min active',
    '38 turns',
    '$2.41',
  ])
  expect(workedWords({ attempts: 2, active: '1 min', turns: 1, cost: null })).toEqual([
    '2 attempts',
    '1 min active',
    '1 turn',
    'cost not counted',
  ])
  expect(workedWords({ attempts: 1, active: null, turns: 0, cost: null })).toEqual([
    '1 attempt',
    'figures not counted yet',
  ])
  expect(workedWords({ attempts: 1, active: null, turns: 4, cost: null })).toEqual([
    '1 attempt',
    'no active time yet',
    '4 turns',
    'cost not counted',
  ])
  expect(workedWords({ attempts: 0, active: '0 ms', turns: 0, cost: null })).toEqual(['no attempt yet'])
})

test('the sizes read as their letters', () => {
  expect(['small', 'medium', 'large'].map(sizeLetter)).toEqual(['S', 'M', 'L'])
})

test('an option is recommended when the recommendation is or starts with its label, whole word, any case', () => {
  const ask = { recommendation: 'Option A: it is cheaper', default: 'Option B', answer: 'Option B' }
  expect(optionChips('option a', ask)).toEqual(['Recommended'])
  expect(optionChips('Option B', ask)).toEqual(['Default', 'Answer'])
  expect(optionChips('Option', { ...ask, default: null, answer: null })).toEqual(['Recommended'])
  expect(optionChips('Opt', { ...ask, default: null, answer: null })).toEqual([])
  expect(optionChips('', { ...ask, default: null, answer: null })).toEqual([])
})

test('session states have an explicit tone: working accent, trouble warn, the rest quiet', () => {
  expect(SESSION_TONES.working).toBe('accent')
  expect(SESSION_TONES.stuck).toBe('warn')
  expect(SESSION_TONES.dead).toBe('neutral')
})

test('only a green verify run passed', () => {
  expect(checkPassed('green')).toBe(true)
  expect(checkPassed('red')).toBe(false)
  expect(checkPassed('blocked')).toBe(false)
  expect(checkPassed('whatever')).toBe(false)
})

const ZERO_TOKENS = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

test('tokens show as counted when any is nonzero; all zero is a dash while partial or after turns ran', () => {
  expect(tokensCounted({ partial: true, turns: 3, tokens: { ...ZERO_TOKENS, output: 5 } })).toBe(true)
  expect(tokensCounted({ partial: true, turns: 3, tokens: ZERO_TOKENS })).toBe(false)
  expect(tokensCounted({ partial: false, turns: 27, tokens: ZERO_TOKENS })).toBe(false)
  expect(tokensCounted({ partial: false, turns: 0, tokens: ZERO_TOKENS })).toBe(true)
  expect(tokensCounted({ partial: false, turns: 27, tokens: { ...ZERO_TOKENS, cacheWrite: 1 } })).toBe(true)
})

test('tool calls are a dash until a source counts them; cost shows cents under ten dollars', () => {
  expect(toolCallsCounted({ toolCalls: null })).toBe(false)
  expect(toolCallsCounted({ toolCalls: 0 })).toBe(true)
  expect(dollars(null)).toBeNull()
  expect(dollars(3.456)).toBe('$3.46')
  expect(dollars(1234.5)).toBe('$1,235')
})

test('the first triage line is the filing at the Issue creation, an amendment keeps its own time', () => {
  const issue = {
    createdAt: '2026-11-08T10:00:00.000Z',
    triage: [{ at: '2026-11-08T11:00:00.000Z' }, { at: '2026-11-08T12:00:00.000Z' }],
  } as Pick<ReadIssueDetail, 'createdAt' | 'triage'>
  expect(triageAt(issue, 0)).toBe('2026-11-08T10:00:00.000Z')
  expect(triageAt(issue, 1)).toBe('2026-11-08T12:00:00.000Z')
})

test('an activity label is run through the plain words', () => {
  const groups = activityGroups({
    timeline: [line(at(9, 10, 0), 'noted', 'Self-watch: lead lead- five three nine - one idle')],
    sessions: [],
    now: 0,
    closed: true,
  })
  expect(groups[0]?.steps[0]?.label).toBe('Self-watch: the lead idle')
})

test('what a ship shows says whether it was tried in use', () => {
  expect(shownLine({ tried: 'live', live: 'the mini' })).toBe('Live on the mini, tried live')
  expect(shownLine({ tried: 'tested', live: 'the mini' })).toBe('Tested, not tried live')
  expect(shownLine({ tried: null, live: 'the mini' })).toBe('Live on the mini')
  expect(shownLine({ tried: null, live: null })).toBeNull()
})
