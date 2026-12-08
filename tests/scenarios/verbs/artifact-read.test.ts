import { afterAll, beforeAll, expect, test } from 'bun:test'
import { startVerbsWorld, type VerbsWorld } from './support.ts'

/**
 * The owner's read marks (`artifact read`, `artifact collection-read`): the artifact list and the collection list say
 * what changed since he looked (a new revision and its note, a lead's reply to his comment, a page added to a
 * collection). He marks, or the orchestrator on his word (recorded as relayed); a lead never. Through the real CLI against the real server.
 */
let v: VerbsWorld
let report = ''

interface Seen {
  seenAt: string | null
  changes: { kind: string; text: string }[]
}
const bodyOf = (out: { json: Record<string, unknown> | null }): Record<string, unknown> => {
  if (!out.json) throw new Error('the verb printed no JSON')
  return out.json
}
const idOf = (out: { json: Record<string, unknown> | null }) => (bodyOf(out).artifact as { id: string }).id
const listed = async (id: string): Promise<Seen> => {
  const list = bodyOf(await v.run(['artifact', 'list'])).artifacts as {
    id: string
    changedSinceSeen: Seen
  }[]
  const found = list.find((a) => a.id === id)
  if (!found) throw new Error(`${id} is not in the list`)
  return found.changedSinceSeen
}
const pause = () => Bun.sleep(20)

beforeAll(async () => {
  v = await startVerbsWorld()
  const made = await v.run(
    [
      'artifact',
      'new',
      '--repo',
      'example',
      '--title',
      'Orb review',
      '--content',
      '<h1>Orb</h1><p>Do it.</p>',
      '--content-format',
      'html',
    ],
    'agent',
  )
  expect(made.code).toBe(0)
  report = idOf(made)
})

afterAll(async () => {
  await v.stop()
})

test('an artifact he has not opened lists as new', async () => {
  const seen = await listed(report)
  expect(seen.seenAt).toBeNull()
  expect(seen.changes).toMatchObject([{ kind: 'new', text: 'Not opened yet' }])
})

test('a lead cannot mark; the orchestrator marks on his word, and his own look replaces the relayed mark', async () => {
  const refused = await v.run(['artifact', 'read', report], 'agent')
  expect(refused.code).not.toBe(0)
  expect(refused.error?.code).toBe('forbidden')
  expect((await listed(report)).seenAt).toBeNull()
  const relayedBy = async () =>
    (await v.w.world.db.sql`SELECT relayed_by FROM factory.artifact_seen WHERE subject_id = ${report}`)[0]?.relayed_by

  expect((await v.run(['artifact', 'read', report], 'orchestrator')).code).toBe(0)
  const seen = await listed(report)
  expect(seen.seenAt).not.toBeNull()
  expect(seen.changes).toEqual([])
  expect(await relayedBy()).toBe('orchestrator')

  expect((await v.run(['artifact', 'read', report])).code).toBe(0)
  expect(await relayedBy()).toBeNull()
})

test('a revision after the mark lists as revised with its note', async () => {
  await pause()
  const revised = await v.run(
    ['artifact', 'revise', report, '--content', '<h1>Orb</h1><p>Do it better.</p>', '--note', 'sharper claim'],
    'agent',
  )
  expect(revised.code).toBe(0)
  expect((await listed(report)).changes).toMatchObject([{ kind: 'revised', text: 'Revision 2: sharper claim' }])

  expect((await v.run(['artifact', 'read', report])).code).toBe(0)
  expect((await listed(report)).changes).toEqual([])
})

test("a lead's reply to his comment after the mark lists as a reply; a mark on an older revision does not clear a later one", async () => {
  const annotated = await v.run(['artifact', 'annotate', report, '--quote', 'Do it better.', '--comment', 'which way?'])
  expect(annotated.code).toBe(0)
  const [row] = await v.w.world.db.sql`SELECT id FROM factory.annotations WHERE artifact_id = ${report}`
  expect((await v.run(['artifact', 'read', report])).code).toBe(0)
  await pause()
  const replied = await v.run(
    ['artifact', 'annotation-reply', report, String(row?.id), '--disposition', 'applied', '--note', 'done'],
    'agent',
  )
  expect(replied.code).toBe(0)
  const seen = await listed(report)
  expect(seen.changes).toMatchObject([{ kind: 'reply' }])
  expect(seen.changes[0]?.text).toContain('Do it better.')
  expect(seen.changes[0]?.text).toContain('applied — done')

  await pause()
  await v.run(['artifact', 'revise', report, '--content', '<h1>Orb</h1><p>Third.</p>'], 'agent')
  // opening revision 1 again records the mark at revision 1 at most: it never moves back past what he saw
  expect((await v.run(['artifact', 'read', report, '--revision', '1'])).code).toBe(0)
  const [mark] = await v.w.world.db.sql`SELECT revision_seen FROM factory.artifact_seen WHERE subject_id = ${report}`
  expect(mark?.revision_seen).toBe(2)
  expect((await listed(report)).changes).toMatchObject([{ kind: 'revised', text: 'Revision 3' }])
  expect((await v.run(['artifact', 'read', report])).code).toBe(0)
  expect((await listed(report)).changes).toEqual([])
})

test('an unknown artifact is 404', async () => {
  const missing = await v.run(['artifact', 'read', 'artifact_nope'])
  expect(missing.code).not.toBe(0)
})

test('a collection lists a page added since his look, and a read mark clears it and marks its pages', async () => {
  const made = await v.run(['artifact', 'collection-new', '--title', 'Orb', '--lead', report, '--key', 'orb'], 'agent')
  const collection = (bodyOf(made).collection as { id: string }).id
  const collections = async (): Promise<Seen> => {
    const all = bodyOf(await v.run(['artifact', 'collection-list'])).collections as {
      id: string
      changedSinceSeen: Seen
    }[]
    const found = all.find((c) => c.id === collection)
    if (!found) throw new Error('the collection is not listed')
    return found.changedSinceSeen
  }

  expect((await collections()).changes).toMatchObject([{ kind: 'new' }])
  const refused = await v.run(['artifact', 'collection-read', collection], 'agent')
  expect(refused.error?.code).toBe('forbidden')
  expect((await v.run(['artifact', 'collection-read', collection])).code).toBe(0)
  expect((await collections()).changes).toEqual([])
  expect((await listed(report)).changes).toEqual([])

  await pause()
  const other = await v.run(
    ['artifact', 'new', '--repo', 'example', '--title', 'Part two', '--content', '# Two'],
    'agent',
  )
  const two = idOf(other)
  expect((await v.run(['artifact', 'collection-edit', collection, '--add', two], 'agent')).code).toBe(0)
  expect((await collections()).changes).toMatchObject([{ kind: 'page', text: 'New page: Part two' }])

  await v.run(['artifact', 'collection-read', collection])
  expect((await collections()).changes).toEqual([])
  expect((await listed(two)).changes).toEqual([])
})
