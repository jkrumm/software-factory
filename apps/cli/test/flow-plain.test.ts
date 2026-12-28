import { expect, test } from 'bun:test'
import { emptyWorkCounts, OPEN_ISSUE_STATES, dayWords } from '@software-factory/contract'
import { flowPlain } from '../src/plain-forms.ts'

const issue = (n: number, repo: string, hours: number) => ({
  id: `issue_${n}`,
  repo,
  title: `Change ${n}`,
  waitReason: 'review',
  since: new Date(Date.parse('2026-11-07T12:00:00Z') - hours * 3_600_000).toISOString(),
})

const flow = () => {
  const states = Object.fromEntries(
    OPEN_ISSUE_STATES.map((state) => [state, { count: 0, issues: [] as ReturnType<typeof issue>[] }]),
  )
  states.waiting = { count: 6, issues: [72, 50, 5, 4, 3, 2].map((hours, i) => issue(i + 1, 'app', hours)) }
  states.queued = { count: 1, issues: [issue(7, 'app', 1)] }
  return {
    at: '2026-11-07T12:00:00.000Z',
    states,
    closedRecently: [
      { repo: 'lib', outcome: 'done' },
      { repo: 'app', outcome: 'cancelled' },
    ],
    perProject: [{ repo: 'app', open: 7, work: { ...emptyWorkCounts(), inWork: 6, notStarted: 1 } }],
    trend: { shipped: [0, 1, 2, 3, 4, 5, 6], shippedBefore: 9 },
    queueStates: { global: 'run' },
  }
}

test('read flow prints the counts, a line per project and the five oldest waits', () => {
  const lines = flowPlain(flow()).split('\n')
  expect(lines[0]).toBe(`window\t24h to ${dayWords('2026-11-07')}, 12:00\tclosed 2, shipped 1\tqueue run`)
  expect(lines.slice(1, 6)).toEqual(['settling\t0', 'queued\t1', 'working\t0', 'waiting\t6', 'watching\t0'])
  // a repo that only shipped has its line too
  expect(lines.slice(6, 9)).toEqual([
    'project\topen\trunning\tqueued\tshipped-24h',
    'app\t7\t0\t1\t0',
    'lib\t0\t0\t0\t1',
  ])
  expect(lines[9]).toStartWith('work\tnot started 1, in work 6 (running 0), checking 0')
  const waits = lines.filter((line) => line.startsWith('wait\t'))
  expect(waits).toHaveLength(5)
  expect(waits[0]).toBe('wait\tissue_1\tapp\t3d\treview\tChange 1')
})
