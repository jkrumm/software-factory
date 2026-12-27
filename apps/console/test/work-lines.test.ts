import { describe, expect, test } from 'bun:test'
import { agentOver, phases, presentStep, timeline } from '../src/lib/agent.ts'
import { type StoryEntry, turnsWork, workLines } from '../src/lib/work-lines.ts'

let n = 0
const entry = (kind: StoryEntry['kind'], at: string, rest: Partial<StoryEntry> = {}): StoryEntry => ({
  n: ++n,
  kind,
  from: `2026-12-26T${at}:00.000Z`,
  to: `2026-12-26T${at}:00.000Z`,
  text: null,
  work: null,
  count: 0,
  names: [],
  namesCut: false,
  parent: null,
  ...rest,
})
const said = (at: string, text: string) => entry('sentence', at, { text })
const stretch = (at: string, to: string, work: StoryEntry['work'], count: number, names: string[]) =>
  entry('stretch', at, { to: `2026-12-26T${to}:00.000Z`, work, count, names })
const at = (time: string) => Date.parse(`2026-12-26T${time}:00.000Z`)

describe('workLines', () => {
  test('one grey line holds everything between two sentences, each name once', () => {
    const lines = workLines([
      said('10:00', 'Reading the row.'),
      stretch('10:01', '10:03', 'changing', 20, ['a.ts', 'b.ts']),
      stretch('10:04', '10:05', 'changing', 9, ['b.ts']),
      stretch('10:05', '10:06', 'checking', 1, ['make check']),
      entry('helper', '10:02', { text: 'Draft the docs' }),
      said('10:07', 'Green.'),
    ])
    expect(lines.map((line) => line.kind)).toEqual(['sentence', 'between', 'sentence'])
    expect(lines[1]).toMatchObject({
      words: '29 edits in 2 files, 1 check, 1 helper',
      names: ['a.ts', 'b.ts', 'make check', 'Helper: Draft the docs'],
      seconds: 300,
    })
  })

  test('work before the first and after the last sentence is told, and nothing of nothing', () => {
    expect(workLines([])).toEqual([])
    const lines = workLines([
      entry('compaction', '09:00'),
      said('09:01', 'On.'),
      stretch('09:02', '09:03', 'reading', 3, []),
    ])
    expect(lines.map((line) => (line.kind === 'between' ? line.words : line.text))).toEqual([
      'Tidied its memory',
      'On.',
      '3 looks',
    ])
  })
})

describe('the bar and the present step', () => {
  const entries = [stretch('10:00', '10:02', 'reading', 4, []), stretch('10:02', '10:09', 'changing', 12, [])]

  test('a phase not reached is ahead, the running one current', () => {
    const bar = phases(
      entries,
      { work: 'changing', since: '2026-12-26T10:10:00.000Z', count: 1, name: 'x' },
      at('10:11'),
    )
    expect(bar.map((phase) => phase.state)).toEqual(['done', 'current', 'ahead', 'ahead', 'ahead'])
    expect(bar[1]?.ms).toBe(8 * 60_000)
  })

  test('a wait is named, a long change says its minutes, a silence says when it was heard', () => {
    const present = { work: 'landing' as const, since: '2026-12-26T16:01:00.000Z', count: 1, name: 'land' }
    const now = at('16:05')
    const heardAt = '2026-12-26T16:04:00.000Z'
    expect(presentStep({ now, present, heardAt, station: { kind: 'ci', since: present.since, on: '' } }).words).toBe(
      'Landing: waits for CI',
    )
    expect(presentStep({ now, present: { ...present, work: 'changing' }, heardAt, station: null }).words).toBe(
      'Writing the change, 4 minutes',
    )
    expect(presentStep({ now: at('17:00'), present: null, heardAt, station: null })).toMatchObject({ tone: 'quiet' })
    expect(
      presentStep({
        now,
        present: null,
        heardAt,
        station: null,
        issue: {
          state: 'waiting',
          reason: 'dependency',
          waitingOnOwner: false,
          summary: '',
          edges: { after: [{ issue: 'issue_9', via: 'wait', open: true, satisfied: false, held: false }], before: [] },
        },
      }).words,
    ).toBe('Asleep until Issue 9 is done. It wakes by itself')
  })

  test('a waiting agent whose process was ended is asleep, and a resting chat agent is not at work', () => {
    const sessions = [{ id: 'lead-7-1', state: 'dead' }] as Parameters<typeof agentOver>[0]['sessions']
    expect(agentOver({ state: 'waiting', reason: 'dependency', sessions }, 'lead-7-1')).toBe(false)
    expect(agentOver({ state: 'waiting', reason: 'lead_gone', sessions }, 'lead-7-1')).toBe(true)
    expect(agentOver({ state: 'working', reason: null, sessions }, 'lead-7-1')).toBe(true)
    expect(agentOver({ state: 'waiting', reason: 'dependency', sessions }, 'lead-7-0')).toBe(true)
    const present = { work: 'checking' as const, since: '2026-12-26T16:01:00.000Z', count: 1, name: 'make check' }
    const agent = { state: 'resting' as const, since: present.since }
    expect(presentStep({ now: at('16:05'), present, heardAt: present.since, station: null, agent }).words).toBe(
      'Asleep until it is written to. It wakes by itself',
    )
  })

  test('a wait the agent did not work through is hatched in the time bar', () => {
    const span = { why: null, name: null, machine: null, source: '' }
    // the agent's own story runs to 10:15; the first wait began before it did and is no part of its time
    const segments = timeline(
      [...entries, said('10:15', 'Live.')],
      [
        { kind: 'owner', from: '2026-12-26T08:00:00.000Z', to: '2026-12-26T09:00:00.000Z', ...span },
        { kind: 'ci', from: '2026-12-26T10:09:00.000Z', to: '2026-12-26T10:14:00.000Z', ...span },
        { kind: 'check', from: '2026-12-26T10:03:00.000Z', to: '2026-12-26T10:04:00.000Z', ...span },
      ],
    )
    expect(segments.map((segment) => [segment.kind, segment.ms / 60_000])).toEqual([
      ['reading', 2],
      ['changing', 7],
      ['waiting', 5],
    ])
  })
})

type Message = Parameters<typeof turnsWork>[0][number]

const message = (n: number, rest: Partial<Message>): Message =>
  ({
    n,
    id: `m${n}`,
    thread: 1,
    plan: null,
    author: 'owner',
    kind: 'message',
    to: null,
    text: `message ${n}`,
    sourceSha: null,
    heldWhy: null,
    state: null,
    storedAt: '2026-12-26T10:00:00.000Z',
    typedAt: null,
    takenAt: null,
    answeredAt: null,
    ...rest,
  }) as Message
const asked = (n: number, takenAt: string, state: 'reading' | 'answered' = 'answered') =>
  message(n, { state, takenAt: `2026-12-26T${takenAt}:00.000Z` })
const answered = (n: number, to: number, time: string, text: string) =>
  message(n, { author: 'thread', kind: 'answer', to, text, storedAt: `2026-12-26T${time}:00.000Z` })
const texts = (lines: ReturnType<typeof workLines> | undefined) =>
  lines?.map((line) => (line.kind === 'sentence' ? line.text : line.words))

describe('the work under his messages', () => {
  test('sentences, stretches and helpers go to the message that was open then, also past a change of agent', () => {
    const work = turnsWork(
      [asked(1, '10:00'), answered(2, 1, '10:10', 'Done.'), asked(3, '11:00', 'reading')],
      [
        said('10:01', 'Reading the row.'),
        stretch('10:02', '10:03', 'reading', 14, ['a.ts', 'b.ts']),
        entry('helper', '10:04', { text: 'Draft the docs' }),
        said('10:10', '[#1]\nDone.'),
        // the first agent ended; what a chat's agent does by itself between two messages is under neither
        said('10:40', 'Waking to look.'),
        said('11:01', 'On it.'),
        stretch('11:02', '11:03', 'changing', 2, ['a.ts']),
      ],
      [{ id: 'h', title: 'Look at the queue', since: '2026-12-26T11:02:00.000Z', parent: null }],
      at('11:04'),
    )
    expect(texts(work.get(1)?.lines)).toEqual(['Reading the row.', 'Read 2 files, 1 helper'])
    expect(work.get(1)).toMatchObject({ open: false, seconds: 600, helperCount: 1, helpers: [] })
    expect(work.get(1)?.lines.every((line) => line.kind === 'sentence' || line.names.length === 0)).toBe(true)
    expect(texts(work.get(3)?.lines)).toEqual(['On it.', '2 edits in 1 file'])
    expect(work.get(3)).toMatchObject({ open: true, helpers: [{ id: 'h', title: 'Look at the queue' }] })
  })

  test('an open message shows its last three sentences and what lies between them', () => {
    const work = turnsWork(
      [asked(1, '10:00', 'reading')],
      [
        said('10:01', 'One.'),
        stretch('10:02', '10:02', 'checking', 1, ['make']),
        said('10:03', 'Two.'),
        said('10:04', 'Three.'),
        stretch('10:05', '10:05', 'checking', 1, ['make']),
        said('10:06', 'Four.'),
      ],
      [],
      at('10:07'),
    )
    expect(texts(work.get(1)?.lines)).toEqual(['Two.', 'Three.', '1 check', 'Four.'])
  })

  test('the answer is not doubled: a long one, a redacted one, and two answered at once', () => {
    const long = `Long report. ${'word '.repeat(1200)}end`
    expect(long.length).toBeGreaterThan(6_000)
    const work = turnsWork(
      [
        asked(1, '10:00'),
        answered(2, 1, '10:10', long),
        asked(3, '10:11'),
        asked(4, '10:12'),
        answered(5, 3, '10:20', 'The key is sk-abcdefghijklmnop now.'),
        answered(6, 4, '10:20', 'Second.'),
      ],
      [
        said('10:01', 'Looking.'),
        said('10:10', `${long.slice(0, 1999)}…`),
        said('10:13', 'Also looking.'),
        said('10:20', '[#3]\nThe key is [redacted] now.\n[#4]\nSecond.'),
      ],
      [],
      at('10:30'),
    )
    expect(texts(work.get(1)?.lines)).toEqual(['Looking.'])
    expect(texts(work.get(4)?.lines)).toEqual(['Also looking.'])
  })

  test('a closing text with a line before its first block is not doubled', () => {
    const work = turnsWork(
      [
        asked(1, '10:00'),
        asked(2, '10:01'),
        answered(3, 1, '10:05', 'Both are read.\n\nEight steps wait.'),
        answered(4, 2, '10:05', 'None is paused.'),
      ],
      [said('10:02', 'Looking.'), said('10:05', 'Both are read.\n\n[#1]\nEight steps wait.\n\n[#2]\nNone is paused.')],
      [],
      at('10:06'),
    )
    expect(texts(work.get(2)?.lines)).toEqual(['Looking.'])
  })

  test('a helper of an earlier message is still at work, and words said before are not the answer', () => {
    const work = turnsWork(
      [asked(1, '10:00'), answered(2, 1, '10:01', 'Done.'), asked(3, '10:05', 'reading')],
      [said('10:12', 'Done.')],
      [{ id: 'h', title: 'Look at the queue', since: '2026-12-26T10:00:00.000Z', parent: null }],
      at('10:13'),
    )
    expect(texts(work.get(3)?.lines)).toEqual(['Done.'])
    expect(work.get(3)?.helpers).toHaveLength(1)
  })

  test('an old chat whose story is gone, and an answer that was all there was, show no fold', () => {
    const messages = [asked(1, '10:00'), answered(2, 1, '10:01', 'Yes.')]
    expect(turnsWork(messages, [], [], at('11:00')).size).toBe(0)
    expect(turnsWork(messages, [said('10:01', 'Yes.')], [], at('11:00')).size).toBe(0)
  })
})
