import { afterAll, beforeAll, expect, test } from 'bun:test'
import { startVerbsWorld, type VerbsWorld } from './support.ts'

/**
 * A Report that asks for the owner's comments (`--comments-within`) reaches Needs you without holding anything, and his
 * read mark clears it; one without the flag stays off. Through the real CLI against the real server.
 */
let v: VerbsWorld

beforeAll(async () => {
  v = await startVerbsWorld()
})

afterAll(async () => {
  await v.stop()
})

const file = (title: string, ...flags: string[]) =>
  v.run(['artifact', 'new', '--repo', 'example', '--title', title, '--content', 'Defaults below.', ...flags], 'agent')

const needs = async () => {
  const out = await v.run(['read', 'needs'])
  expect(out.code).toBe(0)
  return out.json as unknown as {
    items: { kind: string; id: string; title: string; defaultAt: string | null; holds: { issues: string[] } }[]
    counts: { comment: number; yours: number }
  }
}

const idOf = (out: { json: Record<string, unknown> | null }) => (out.json as { artifact: { id: string } }).artifact.id

test('a Report with the flag is on Needs you with its default time until he opens it; one without is not', async () => {
  const quiet = await file('For information')
  expect(quiet.json?.next).toBeUndefined()
  expect((await needs()).counts).toMatchObject({ comment: 0, yours: 0 })

  const before = Date.now()
  const asked = await file('Look review', '--comments-within', '24')
  expect(asked.code).toBe(0)
  const artifact = asked.json?.artifact as { id: string; commentsBy: string }
  expect(Date.parse(artifact.commentsBy) - before).toBeGreaterThanOrEqual(24 * 3_600_000 - 60_000)
  expect(asked.json?.next).toContain(artifact.commentsBy)

  const listed = await needs()
  expect(listed.counts).toMatchObject({ comment: 1, yours: 1 })
  expect(listed.items).toEqual([
    expect.objectContaining({ kind: 'comment', id: artifact.id, defaultAt: artifact.commentsBy }),
  ])
  expect(listed.items[0]?.holds.issues).toEqual([])
  expect(listed.items.map((item) => item.id)).not.toContain(idOf(quiet))

  const read = await v.run(['artifact', 'read', artifact.id])
  expect(read.code).toBe(0)
  expect((await needs()).counts).toMatchObject({ comment: 0, yours: 0 })
})

test('opening a collection it is in is not opening it', async () => {
  const asked = idOf(await file('A page', '--comments-within', '24'))
  const made = await v.run(['artifact', 'collection-new', '--title', 'Evidence', '--repo', 'example', '--add', asked])
  expect(made.code).toBe(0)
  const collection = (made.json as { collection: { id: string } }).collection.id
  expect((await v.run(['artifact', 'collection-read', collection])).code).toBe(0)
  expect((await needs()).counts.comment).toBe(1)

  expect((await v.run(['artifact', 'read', asked])).code).toBe(0)
  expect((await needs()).counts.comment).toBe(0)
})

test("a lead's Report asks the same way and its Issue does not wait; a Spec takes no ask", async () => {
  const filed = await v.run(['issue', 'new', '--repo', 'example', '--title', 'A build', '--alone'])
  const issue = String(filed.json?.issue)
  const submit = (kind: string) =>
    v.run([
      'artifact',
      'submit',
      issue,
      '--attempt',
      '1',
      '--kind',
      kind,
      '--title',
      `A ${kind}`,
      '--content',
      'Words.',
      '--comments-within',
      '1',
    ])

  const spec = await submit('spec')
  expect(spec.code).not.toBe(0)

  const report = await submit('report')
  expect(report.code).toBe(0)
  expect(report.json?.issue).toBeNull()
  expect((await needs()).items).toEqual([expect.objectContaining({ kind: 'comment', id: idOf(report), issue })])

  // a retire ends the ask as his read mark does
  expect((await v.run(['artifact', 'retire', idOf(report)], 'agent')).code).toBe(0)
  expect((await needs()).counts.comment).toBe(0)
})
