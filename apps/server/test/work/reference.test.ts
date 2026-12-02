import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { BLOCKS, blockEnd, blockStart, generated, withReference } from '../../src/domains/work/reference.ts'

const LANGUAGE = join(import.meta.dir, '..', '..', '..', '..', 'docs', 'language.md')

test('the generated blocks in docs/language.md are the ones the contract makes', async () => {
  const document = await Bun.file(LANGUAGE).text()
  expect(withReference(document)).toBe(document)
})

test('the file holds no Mermaid fence', async () => {
  expect(await Bun.file(LANGUAGE).text()).not.toMatch(/^\s*(`{3,}|~{3,})\s*mermaid/m)
})

test('a hand edit inside a block is undone, and a document missing a block is refused', async () => {
  const document = await Bun.file(LANGUAGE).text()
  const events = generated('events')
  expect(withReference(document.replace(events, events.replace('| `filed` |', '| `filed` | hand edit |')))).toBe(
    document,
  )
  const stale = BLOCKS.map((block) => `${blockStart(block)}\nold\n${blockEnd(block)}`).join('\n')
  expect(withReference(stale)).toBe(BLOCKS.map(generated).join('\n'))
  expect(withReference('# no markers\n')).toBeNull()
})

test('the machine table holds every state, its first event and the way out of closed', () => {
  const table = generated('machine')
  for (const row of [
    '| (new) | `filed` | `settling` |',
    '| `closed` | `reopened` | `queued` |',
    '| `watching` | `watch_passed`',
  ]) {
    expect(table).toContain(row)
  }
  expect(table).not.toContain('mermaid')
})

test('the event table names every event with its senders, and the reasons name their words', () => {
  expect(generated('events')).toContain('| `stalled` |')
  expect(generated('events')).toContain('lead, factory |')
  expect(generated('reasons')).toContain(
    '| `load` | the host load is over its ceiling | the host | Not started | machine |',
  )
})
