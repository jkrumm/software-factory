import { afterAll, expect, test } from 'bun:test'
import { createQueryClient } from 'basalt-ui/data'
import { DETAIL_KEEP_MS, isDetail, keepDetailsShort } from '../src/lib/details.ts'
import { STREAM_ROOTS } from '../src/lib/policy.ts'

// the Console's own client (`queries/client.ts`) loads only in a Vite build: the same default, then the same call
const WEEK_MS = 604_800_000
const queryClient = createQueryClient({ defaultOptions: { queries: { gcTime: WEEK_MS } } })
keepDetailsShort(queryClient)

afterAll(() => queryClient.clear())

const gcTime = (key: readonly unknown[]) => queryClient.getQueryCache().find({ queryKey: key, exact: true })?.gcTime

test('an opened thing leaves memory after an hour, set by hand or read', async () => {
  queryClient.setQueryData(['thread', 1], {})
  await queryClient.query({ queryKey: ['thread', 2], queryFn: () => ({}) })
  queryClient.setQueryData(['artifact-list', 'older', 'x'], {})
  expect(DETAIL_KEEP_MS).toBe(3_600_000)
  for (const key of [
    ['thread', 1],
    ['thread', 2],
    ['artifact-list', 'older', 'x'],
  ]) {
    expect(gcTime(key), key.join()).toBe(DETAIL_KEEP_MS)
  }
})

test('what the snapshot stores keeps the default', () => {
  queryClient.setQueryData(['needs'], {})
  queryClient.setQueryData(['artifact-list'], {})
  expect(gcTime(['needs'])).toBe(WEEK_MS)
  expect(gcTime(['artifact-list'])).toBe(WEEK_MS)
})

test('a detail and the older pages of a list are the ones the snapshot leaves out', () => {
  const left = ['artifact', 'issue', 'story', 'screen', 'tree', 'spans', 'chat', 'thread', 'ship-picture']
  for (const root of new Set([...STREAM_ROOTS, ...left])) {
    expect(isDetail([root, 1]), root).toBe(left.includes(root))
    expect(isDetail([root, 'older']), root).toBe(true)
  }
})
