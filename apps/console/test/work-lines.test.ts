import { describe, expect, test } from 'bun:test'
import { agentOver, phases, presentStep, timeline } from '../src/lib/agent.ts'
import { type StoryEntry, workLines } from '../src/lib/work-lines.ts'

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
