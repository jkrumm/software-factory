import { expect, test } from 'bun:test'
import { sayLine, stationWords } from '../../src/read/say.ts'

test('says the first sentence without markdown, at most 90 characters', () => {
  expect(sayLine('## Plan\n\nsecond')).toBe('Plan')
  expect(sayLine('- Fixed [the read](https://example.com) in story.ts, e.g. the fold. Next: tests.')).toBe(
    'Fixed the read in story.ts, e.g. the fold.',
  )
  expect(sayLine('1) ![The flow](docs/flow.png) is drawn.')).toBe('The flow is drawn.')
  expect(sayLine('```sh\nls\n```\nNow the tests:')).toBe('Now the tests')
  expect(sayLine(`${'word '.repeat(40)}end.`)?.length).toBeLessThanOrEqual(90)
  expect(sayLine('\n```\nonly code')).toBeNull()
})

test('says the open step in the words of the station', () => {
  const step = { work: 'changing' as const, name: 'apps/server/src/read/say.ts', since: new Date(), to: new Date() }
  expect(stationWords('building', null, step)).toBe('Changing say.ts')
  expect(stationWords('building', null, { ...step, work: 'checking', name: 'bun test' })).toBe('Running checks')
  expect(stationWords('landing', { kind: 'merge_line', name: null }, step)).toBe('In the merge line')
})
