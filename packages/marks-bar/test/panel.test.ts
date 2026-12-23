import { describe, expect, test } from 'bun:test'
import { buildToolbar, forceDevMode } from '../scripts/bundle.ts'
import {
  cleanStorage,
  answerLine,
  answeredText,
  LABEL,
  OPEN_SHORTCUT,
  OFFLINE_LINE,
  readAnswers,
  isConnected,
  storageKey,
  verdictWord,
  type Answer,
  type MarkStorage,
} from '../src/panel.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const answer = (over: Partial<Answer> = {}): Answer => ({
  id: 'mark_1',
  comment: 'Make the card wider',
  disposition: 'applied',
  note: 'The card is 480 px wide now',
  issue: 8551,
  closedAt: '2026-12-19T10:00:00.000Z',
  ...over,
})

function fakeStorage(initial: Record<string, string> = {}): MarkStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial))
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  }
}

describe('the build', () => {
  test('forces every dev check on and counts them', () => {
    const source = 'a(process.env.NODE_ENV === "development"); b(process.env.NODE_ENV === "development")'
    expect(forceDevMode(source)).toEqual({ contents: 'a(true); b(true)', count: 2 })
    expect(forceDevMode('nothing to force').count).toBe(0)
  })

  test('builds one script between 500,000 and 800,000 bytes with the dev check forced', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'marks-bar-'))
    try {
      const { file, bytes } = await buildToolbar({ outdir: dir })
      expect(bytes).toBeGreaterThan(500_000)
      expect(bytes).toBeLessThan(800_000)
      const text = await Bun.file(file).text()
      expect(text).not.toContain('process.env.NODE_ENV')
      expect(text).toContain('data-repo')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }, 60_000)
})

describe('the words', () => {
  test('the label invites a mark, and a second part counts the answers once there are any', () => {
    expect(LABEL).toBe('Mark this page')
    expect(answeredText(0)).toBeNull()
    expect(answeredText(2)).toBe('2 answered')
  })

  test("the label opens the toolbar by its own shortcut, bubbling to the document's listener", () => {
    expect(OPEN_SHORTCUT).toEqual({ key: 'f', metaKey: true, shiftKey: true, bubbles: true })
  })

  test('the red line says the marks stay on the page', () => {
    expect(OFFLINE_LINE).toBe('Not connected to the factory: marks stay on this page')
  })

  test('a verdict is applied, declined or kept for the next sitting', () => {
    expect(verdictWord('applied')).toBe('applied')
    expect(verdictWord('declined')).toBe('declined')
    expect(verdictWord('deferred')).toBe('kept for the next sitting')
    expect(verdictWord(null)).toBe('kept for the next sitting')
  })

  test('a line has his words, the verdict, what is true now and the Issue', () => {
    expect(answerLine(answer())).toEqual({
      words: 'Make the card wider',
      verdict: 'applied',
      now: 'The card is 480 px wide now',
      issue: 'Issue 8551',
    })
    expect(answerLine(answer({ note: '  ', issue: null, disposition: 'deferred' }))).toEqual({
      words: 'Make the card wider',
      verdict: 'kept for the next sitting',
      now: null,
      issue: null,
    })
  })
})

describe('the storage cleaner', () => {
  const key = storageKey('/work')
  const marks = [
    { id: 'mark_1', comment: 'closed' },
    { id: 'mark_2', comment: 'open' },
    { id: 'local-17', comment: 'a draft the toolbar has not posted' },
  ]

  test('removes the closed marks of the page and keeps the rest', () => {
    const storage = fakeStorage({ [key]: JSON.stringify(marks) })
    expect(cleanStorage({ storage, pathname: '/work', closed: new Set(['mark_1']) })).toBe(1)
    expect(JSON.parse(storage.data.get(key) ?? '[]')).toEqual(marks.slice(1))
  })

  test('removes the key when nothing is left', () => {
    const storage = fakeStorage({ [key]: JSON.stringify(marks.slice(0, 1)) })
    expect(cleanStorage({ storage, pathname: '/work', closed: new Set(['mark_1']) })).toBe(1)
    expect(storage.data.has(key)).toBe(false)
  })

  test('touches no other page and nothing that is not a list', () => {
    const other = storageKey('/other')
    const storage = fakeStorage({ [other]: JSON.stringify(marks), [key]: '{"id":"mark_1"}' })
    expect(cleanStorage({ storage, pathname: '/work', closed: new Set(['mark_1']) })).toBe(0)
    expect(storage.data.get(other)).toBe(JSON.stringify(marks))
    expect(storage.data.get(key)).toBe('{"id":"mark_1"}')
    const broken = fakeStorage({ [key]: 'not json' })
    expect(cleanStorage({ storage: broken, pathname: '/work', closed: new Set(['mark_1']) })).toBe(0)
    expect(cleanStorage({ storage: fakeStorage(), pathname: '/work', closed: new Set(['mark_1']) })).toBe(0)
  })
})

describe('the factory calls', () => {
  test('reads the answers of a pathname', async () => {
    let asked = ''
    const fetcher = (async (url: string) => {
      asked = url
      return Response.json({ answers: [answer(), { nonsense: true }] })
    }) as unknown as typeof fetch
    const answers = await readAnswers({ endpoint: '/marks/r/software-factory', pathname: '/a b', fetcher })
    expect(asked).toBe('/marks/r/software-factory/answers?path=%2Fa%20b')
    expect(answers).toEqual([answer()])
  })

  test('an unanswered or refused read is null, and health is false', async () => {
    const down = (async () => {
      throw new Error('down')
    }) as unknown as typeof fetch
    const refused = (async () => new Response('no', { status: 503 })) as unknown as typeof fetch
    expect(await readAnswers({ endpoint: '/m', pathname: '/', fetcher: down })).toBeNull()
    expect(await readAnswers({ endpoint: '/m', pathname: '/', fetcher: refused })).toBeNull()
    expect(await isConnected({ endpoint: '/m', fetcher: down })).toBe(false)
    expect(await isConnected({ endpoint: '/m', fetcher: refused })).toBe(false)
    expect(
      await isConnected({
        endpoint: '/m',
        fetcher: (async () => Response.json({ status: 'ok' })) as unknown as typeof fetch,
      }),
    ).toBe(true)
  })
})
