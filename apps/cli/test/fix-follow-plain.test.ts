import { expect, test } from 'bun:test'
import { fixFollowPlain } from '../src/plain-forms.ts'

test('a hundred pairs keep the plain fix-follow figures under the output cap', () => {
  const pairs = Array.from({ length: 100 }, (_, at) => ({
    issue: `issue_${at}`,
    title: 'A change whose title is about as long as a title of a change usually is',
    product: 'App',
  }))
  const text = fixFollowPlain({ days: 7, alerts: [], products: [], pairs, bySeat: [], byFiles: [] })
  expect(text).toContain('byFiles')
  expect(text).toContain('pairs: 100 (--format json)')
  expect(text.length).toBeLessThan(8192)
})
