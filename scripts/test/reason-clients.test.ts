import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { REASONS } from '../../packages/contract/src/reasons.ts'
import { problemOf, renderModBlock, renderSkillBlock, TARGETS, withBlock } from '../reason-clients.ts'

const ROOT = join(import.meta.dir, '..', '..')
const textOf = (path: string): string => readFileSync(join(ROOT, path), 'utf8')
const [mod, skill] = TARGETS
if (!mod || !skill) throw new Error('reason-clients: two targets expected')

test('the committed mod and skill hold the table the contract has', () => {
  for (const target of TARGETS) expect(problemOf(textOf(target.path), target)).toBeNull()
})

test('--check fails after a hand edit inside the markers, and names the file', () => {
  for (const target of TARGETS) {
    const text = textOf(target.path)
    const start = text.indexOf(target.start) + target.start.length
    const edited = `${text.slice(0, start)}\nhand edit${text.slice(start)}`
    expect(problemOf(edited, target)).toContain(target.path)
    // regenerating restores it
    expect(problemOf(withBlock(edited, target) ?? '', target)).toBeNull()
  }
})

test('a table that moved (a word changed in the block) is stale, an edit outside the markers is not', () => {
  const text = textOf(mod.path)
  expect(problemOf(text.replace("'host load'", "'a host'"), mod)).toContain('not the reason table')
  expect(problemOf(`${text}// a line after the block\n`, mod)).toBeNull()
})

test('a missing marker is a problem, not a silent pass', () => {
  expect(problemOf('no markers here', mod)).toContain('has no block between')
  expect(problemOf(textOf(skill.path).replace(skill.end, ''), skill)).toContain('has no block between')
})

test('the mod block holds every stored kind with its count and word', () => {
  const block = renderModBlock()
  for (const [kind, row] of Object.entries(REASONS)) {
    expect(block).toContain(
      `  ${kind}: ['${row.count}', ${row.word.includes("'") ? JSON.stringify(row.word) : `'${row.word}'`}],`,
    )
  }
  // the owner's pause is no wait for him, in the mod's table as in the Console's
  expect(block).toContain("paused: ['inWork', 'paused by you']")
  expect(block).not.toMatch(/Ready|Held/)
})

test('the skill block says each reason word once per count, with its stored kinds', () => {
  const block = renderSkillBlock()
  expect(block).toContain('| waits for you | `decision`, `review`, `errand` | you |')
  expect(block).toContain('| host load | `load` | the machine |')
  expect(block).toContain('| subscriptions | `window`, `cap` (history) | the machine or the clock |')
  expect(block).not.toMatch(/Ready|Held/)
})

test('the CLI --check exits 0 on the committed files', async () => {
  const proc = Bun.spawn(['bun', join(ROOT, 'scripts', 'reason-clients.ts'), '--check'], {
    stdout: 'pipe',
    stderr: 'pipe',
  })
  expect(await proc.exited).toBe(0)
})
