import { describe, expect, test } from 'bun:test'
import { planContextPlain, planListPlain } from '../src/plain-forms.ts'

const none = { total: 0, cut: 0, items: [] }

describe('plan context --format plain', () => {
  test('one overlap line per pair of duplicate chains, with what a side left out', () => {
    const side = (...items: string[]) => ({ total: items.length, cut: 0, items })
    const lines = planContextPlain({
      project: { name: 'app', ship: [], deploy: { targets: [] }, checks: null },
      mergePrice: { lanes: {}, ci: {}, fastBudgetMs: null },
      work: {
        issues: { open: 0, byState: {}, oldestWait: null, list: none },
        rows: { byState: {}, filable: none, waiting: none },
        overlaps: {
          total: 3,
          cut: 2,
          items: [
            {
              repo: 'lib',
              left: side('app:ag-entry'),
              right: { total: 3, cut: 2, items: ['brain:be-standard'] },
              paths: side('src/effect'),
            },
          ],
        },
      },
      queue: { waitingOnHost: { issues: 0, repos: none }, closeDays: 7, closesPerDay: [] },
      holds: none,
      later: none,
      initiatives: none,
      seats: { seats: [] },
      fixFollow: {},
      followUps: { list: none },
      handovers: none,
      redSteps: [],
      decided: none,
      ideas: none,
    }).split('\n')
    expect(lines).toContain('overlap\tlib\tapp:ag-entry\tbrain:be-standard +2\tsrc/effect')
    expect(lines).toContain('cut: overlaps=2')
  })

  test('the merge line states places, Issues ahead, landings a day and days ahead', () => {
    const lines = planContextPlain({
      project: { name: 'basalt-ui', ship: [], deploy: { targets: [] }, checks: null },
      mergePrice: { lanes: {}, ci: {}, fastBudgetMs: null, places: 2, ahead: 4, landedPerDay: 2, daysAhead: 2 },
      work: {
        issues: { open: 0, byState: {}, oldestWait: null, list: none },
        rows: { byState: {}, filable: none, waiting: none },
        overlaps: none,
      },
      queue: { waitingOnHost: { issues: 0, repos: none }, closeDays: 7, closesPerDay: [] },
      holds: none,
      later: none,
      initiatives: none,
      seats: { seats: [] },
      fixFollow: {},
      followUps: { list: none },
      handovers: none,
      redSteps: [],
      decided: none,
      ideas: none,
    }).split('\n')
    expect(lines.find((line) => line.startsWith('merge '))).toContain(' places=2 ahead=4 landedPerDay=2 daysAhead=2 ')
  })
})

test('plan list --format plain prints later in the status column of a later plan', () => {
  const entry = {
    plan: 'app/next',
    product: 'app',
    status: 'later',
    state: 'later',
    rank: null,
    days: 0,
    ready: 0,
    blocked: {},
    held: 0,
    appetite: null,
  }
  expect(planListPlain({ queueRead: true, plans: [entry] })).toStartWith('-\tlater\tapp\tapp/next\t')
})
