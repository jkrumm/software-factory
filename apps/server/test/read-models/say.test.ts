import { expect, test } from 'bun:test'
import { firstSentence, stationWords } from '../../src/read/say.ts'

test('says the first sentence without markdown, at most 90 characters', () => {
  expect(firstSentence('## Plan\n\nsecond')).toBe('Plan')
  expect(firstSentence('- Fixed [the read](https://example.com) in story.ts, e.g. the fold. Next: tests.')).toBe(
    'Fixed the read in story.ts, e.g. the fold.',
  )
  expect(firstSentence('```sh\nls\n```\nNow the tests:')).toBe('Now the tests')
  expect(firstSentence(`${'word '.repeat(40)}end.`)?.length).toBeLessThanOrEqual(90)
  expect(firstSentence('\n```\nonly code')).toBeNull()
})

test('says the open step in the words of the station', () => {
  const step = { work: 'changing' as const, name: 'apps/server/src/read/say.ts', since: new Date(), to: new Date() }
  expect(stationWords('building', null, step)).toBe('Changing say.ts')
  expect(stationWords('building', null, { ...step, work: 'checking', name: 'bun test' })).toBe('Running checks')
  expect(stationWords('landing', { kind: 'merge_line', name: null }, step)).toBe('In the merge line')
})
