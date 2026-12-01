import { afterAll, beforeAll, expect, test } from 'bun:test'
import { AdmitAnswer, CapacityView } from '@software-factory/contract'
import { type Lab, startLab } from '../planning/lab.ts'

/**
 * The accounts' windows are all that closes one: an open account takes a lead whatever number it runs, one with a
 * 5-hour window above 70 % takes one per sample, and whether an account is open at all is the package's verdict (its
 * weekly ceiling, not a limit of the factory).
 */
let lab: Lab

beforeAll(async () => {
  lab = await startLab({
    repos: { wide: { project: 'apiVersion: factory/v2\nname: wide\nleads: 40\n' } },
    accounts: [
      { id: 'iu', five_hour: null, seven_day: 25 },
      { id: 'me', five_hour: 40, seven_day: 40 },
    ],
    env: { FACTORY_LOOP_HOST_MS: '3600000' },
  })
  expect((await lab.cli(['project', 'sync'])).code).toBe(0)
})

afterAll(async () => {
  await lab.stop()
})

const queued = async (title: string) => {
  const issue = await lab.file('wide', title)
  expect((await lab.cli(['planning', 'settle', '--body', JSON.stringify({ issue, after: [] })])).code).toBe(0)
  return issue
}
/** The picker is polled once a minute: every pass follows a poll. */
const admit = async () => {
  expect((await lab.cli(['capacity', 'refresh'])).code).toBe(0)
  const result = await lab.cli(['capacity', 'admit'])
  expect(result.code).toBe(0)
  return AdmitAnswer.parse(result.json)
}
const cancel = async (issues: string[]) => {
  for (const issue of issues) expect((await lab.cli(['issue', 'cancel', issue, '--reason', 'done'])).code).toBe(0)
}
const view = async () => CapacityView.parse((await lab.cli(['capacity', 'get'])).json)

test('an open account takes every lead of one pass; with every account closed the answer is `window`', async () => {
  const issues: string[] = []
  for (let n = 1; n <= 9; n++) issues.push(await queued(`lead ${n}`))
  const pass = await admit()
  // iu is first in the package's order (no 5-hour window, the most room): nothing but its window closes it
  expect(pass.admitted.map((a) => a.account)).toEqual(Array.from({ length: 9 }, () => 'iu'))
  const seen = await view()
  expect(seen.accounts.find((a) => a.account === 'iu')?.leads).toBe(9)
  await cancel(issues)
  await lab.accounts([
    { id: 'iu', enabled: false },
    { id: 'me', enabled: false },
  ])
  const refused = await queued('no account open')
  const closed = await admit()
  expect(closed.admitted).toEqual([])
  expect(closed.queue.find((e) => e.issue === refused)?.reason?.kind).toBe('window')
  await cancel([refused])
  await lab.accounts([
    { id: 'iu', five_hour: null, seven_day: 25 },
    { id: 'me', five_hour: 40, seven_day: 40 },
  ])
}, 90_000)

test('a window above 70 % takes one lead per sample; with no window an account takes the rest at once', async () => {
  await lab.accounts([
    { id: 'iu', five_hour: 80, seven_day: 20 },
    { id: 'me', enabled: false },
  ])
  const issues = [await queued('one'), await queued('two'), await queued('three')]
  expect((await admit()).admitted).toHaveLength(1)
  // a sample's age is rounded to whole seconds, so the sample can read as taken up to half a second before its time: the next
  // sample has to come more than that after the lead, or the lead counts as already in it
  await Bun.sleep(1100)
  expect((await admit()).admitted).toHaveLength(1)
  await cancel(issues)
  await lab.accounts([
    { id: 'iu', five_hour: null, seven_day: 20 },
    { id: 'me', enabled: false },
  ])
  const more = [await queued('four'), await queued('five'), await queued('six')]
  expect((await admit()).admitted).toHaveLength(3)
  await cancel(more)
}, 90_000)

test("an account below the package's weekly ceiling takes a lead; at it the package closes it and the refusal says so", async () => {
  await lab.accounts([
    { id: 'iu', five_hour: null, seven_day: 90 },
    { id: 'me', enabled: false },
  ])
  const issue = await queued('late in the week')
  expect((await admit()).admitted.map((a) => a.account)).toEqual(['iu'])
  await cancel([issue])
  // the ceiling is the package's rule (95 % of the week until the last day), not a setting of the factory
  await lab.accounts([
    { id: 'iu', five_hour: null, seven_day: 96 },
    { id: 'me', enabled: false },
  ])
  const refused = await queued('at the ceiling')
  const pass = await admit()
  expect(pass.admitted).toEqual([])
  const reason = pass.queue.find((e) => e.issue === refused)?.reason
  expect(reason?.kind).toBe('window')
  expect(reason?.message).toContain('weekly at 96')
  await cancel([refused])
}, 90_000)
