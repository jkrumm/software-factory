import { afterEach, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  ALLOW_FILE,
  checkVocabulary,
  countLabelIn,
  findingsIn,
  markdownFindingsIn,
  parseExceptions,
  RETIRED_COUNT_WORDS,
  ROOT,
  STATE_WORDS,
  SURFACES,
} from '../vocabulary.ts'

let root: string | undefined

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true })
  root = undefined
})

async function check(files: Record<string, string>, allow = '') {
  root = await mkdtemp('/tmp/factory-vocab-')
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
  return checkVocabulary(root, allow, ['src'])
}

describe('what counts as text a person reads', () => {
  test('a stored state as a lone lower-case value is data', () => {
    const source = `const s = 'queued'\nconst key = "working"\nroute({ state: 'waiting' })\nconst t = \`watching\``
    expect(findingsIn('a.ts', source)).toEqual([])
  })

  test('a sentence or a capitalised word with a state word in it is text', () => {
    const source = `const a = 'Settling'\nconst b = 'nothing is working now'\nconst c = \`\${n} waiting\`\nconst d = "Watching 3"`
    expect(findingsIn('a.ts', source).map((f) => [f.line, f.word])).toEqual([
      [1, 'settling'],
      [2, 'working'],
      [3, 'waiting'],
      [4, 'watching'],
    ])
  })

  test('JSX text is read, an attribute value and a comment are only read as a literal or not at all', () => {
    const source = `// a queued comment\nconst x = <p title="state=queued">Settling now</p>\n/* waiting */`
    expect(findingsIn('a.tsx', source).map((f) => [f.line, f.word])).toEqual([[2, 'settling']])
  })

  test("a state's word alone as a label is a copy, a sentence with it is not", () => {
    const source = `const a = 'At work'\nconst b = \`\${n} can start\`\nconst c = 'Nothing is at work'\nconst d = 'queued'`
    expect(findingsIn('a.ts', source).map((f) => [f.line, f.kind, f.word])).toEqual([
      [1, 'copy', 'at work'],
      [2, 'copy', 'can start'],
    ])
  })

  test('a regex with a backtick in it hides nothing after it', () => {
    const source = `const bare = (s: string) => s.replaceAll(/[\`*]|x\\//g, '')\nconst a = 'At work'`
    expect(findingsIn('a.ts', source).map((f) => [f.line, f.kind])).toEqual([[2, 'copy']])
  })

  test('the words of the three counts are not state words', () => {
    expect(findingsIn('a.tsx', `<p>Queued, At work (3 running) and Proving</p>`)).toEqual([])
    // "queued" is the one word for a change no agent has yet (`NOW_WORDS`)
    expect([...STATE_WORDS].sort()).toEqual(['settling', 'waiting', 'watching', 'working'])
  })
})

describe('a synonym of a state', () => {
  test('held, aside, not started, stands and hangs are findings; set aside, code and comments are not', () => {
    const source = `const a = 'Where it stands'\nconst b = <p>Not started</p>\nconst c = 'Set aside'\n// it hangs\nconst d = <p>Aside</p>`
    expect(
      findingsIn('a.tsx', source)
        .filter((f) => f.kind === 'synonym')
        .map((f) => [f.line, f.word])
        .sort((a, b) => Number(a[0]) - Number(b[0])),
    ).toEqual([
      [1, 'stands'],
      [2, 'not started'],
      [5, 'aside'],
    ])
  })
})

describe('a count label that is not the contract table', () => {
  test('a retired word as a bare label, beside a number or among the counts is a finding', () => {
    expect(RETIRED_COUNT_WORDS).toEqual(['ready', 'held', 'paused'])
    for (const text of [
      'Paused',
      '**Held**',
      '3 ready',
      'held 4',
      'Ready: 2',
      'running, paused, checking',
      'Ready and Held',
    ])
      expect(countLabelIn(text)).not.toBeNull()
    expect(countLabelIn(' paused', true)).toBe('paused')
  })

  test("the words as ordinary language, and the table's own labels, are not", () => {
    for (const text of [
      'Not started',
      'In work (2 running)',
      'Checking 1',
      'the lock is held until the deploy',
      'ready to file',
    ])
      expect(countLabelIn(text)).toBeNull()
    expect(countLabelIn(' held until', true)).toBeNull()
  })

  test('code and JSX: a label is read as text a person reads, with its line', () => {
    const source = `const a = \`\${n} paused\`\nconst b = <p>Ready</p>\nconst c = 'ready'\nconst d = '2 held'`
    expect(
      findingsIn('a.tsx', source)
        .map((f) => [f.line, f.word, f.kind])
        .sort((a, b) => Number(a[0]) - Number(b[0])),
    ).toEqual([
      [1, 'paused', 'count'],
      [2, 'ready', 'count'],
      [4, 'held', 'count'],
    ])
  })

  test('markdown: outside code spans, and not in the column that lists the retired words', () => {
    const source = [
      '| Say | Means | Not |',
      '|-|-|-|',
      '| **State** | three counts | queued, paused, ready, held |',
      '',
      'Report what moved (running, paused, checking). A `paused` wait is a kind.',
      '| **Ready** | the old count | |',
    ].join('\n')
    expect(markdownFindingsIn('SKILL.md', source).map((f) => [f.line, f.word])).toEqual([
      [5, 'paused'],
      [6, 'ready'],
    ])
  })

  test('the surfaces name the contract table in the message', async () => {
    const out = await check({ 'src/a.ts': `export const s = '4 held'\n` })
    expect(out).toHaveLength(1)
    expect(out[0]).toContain('Queued, At work, Proving')
  })
})

describe('the allow file', () => {
  test('an exception names its reason and its word', () => {
    expect(parseExceptions('src/a.ts working  # a session state\n').exceptions).toHaveLength(1)
    expect(parseExceptions('src/a.ts working\n').problems).toHaveLength(1)
    expect(parseExceptions('src/a.ts running  # not a state word\n').problems).toHaveLength(1)
    expect(parseExceptions('src/a.ts paused  # an account mode\n').exceptions).toHaveLength(1)
  })

  test('a finding is reported, an exception silences it, and an unused exception fails', async () => {
    const files = { 'src/a.ts': `export const s = 'Waiting for you'\n` }
    expect(await check(files)).toHaveLength(1)
    expect(await check(files, 'src/a.ts waiting  # a session word')).toEqual([])
    expect(await check({ 'src/a.ts': `export const s = 'Nothing yet'\n` }, 'src/a.ts waiting  # stale')).toHaveLength(1)
    expect(await check({ 'src/a.ts': `export const s = 'Paused'\n` }, 'src/a.ts paused  # an account mode')).toEqual([])
  })

  test('a generated file and a test are not read', async () => {
    expect(
      await check({ 'src/language.gen.ts': `export const s = 'Waiting for you'\n`, 'src/a.test.ts': `'Queued here'` }),
    ).toEqual([])
  })
})

test('the surfaces of this repository name no stored state as a word', async () => {
  expect(await checkVocabulary(ROOT, await readFile(ALLOW_FILE, 'utf8'))).toEqual([])
  expect(SURFACES.length).toBeGreaterThan(0)
})
