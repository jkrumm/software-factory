import { expect, test } from 'bun:test'
import { askHumanPush, askHumanVerbs } from '../../src/adapters/shell/ask-human.ts'
import { countedMs, passTime, withPassTime } from '../../src/kernel/pass-time.ts'

test('a MacBook call, a dialog or a verb, is not counted against the pass’s hang limit', async () => {
  let at = 0
  const run = () => {
    at += 25 * 60_000
    return Promise.resolve({ exitCode: 0, stdout: '' })
  }
  const time = passTime(() => at)
  await withPassTime(time, async () => {
    await askHumanPush({ bin: '/bin/ask', home: '/h', run }).push('errand_1' as never)
    await askHumanVerbs({ host: 'macbook-alias', run }).run({ verb: 'dotfiles-sync' })
  })
  expect(at).toBe(50 * 60_000)
  expect(countedMs(time)).toBe(0)
})
