import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { queryWords } from '../src/lib/highlight.ts'
import {
  type IssueEntry,
  contextActions,
  fromWord,
  type PaletteSource,
  pageViewOf,
  placesFor,
  searchPalette,
  textScore,
  viewOf,
  wordIn,
} from '../src/lib/palette.ts'

const issue = (number: number, title: string, over: Partial<IssueEntry> = {}): IssueEntry => ({
  number,
  title,
  repo: 'argo',
  kind: 'feature',
  state: 'working',
  updatedAt: `2026-11-0${(number % 9) + 1}T10:00:00.000Z`,
  ...over,
})
const source = (issues: IssueEntry[]): PaletteSource => ({
  issues,
  documents: [{ id: 'art_1', title: 'Export button spec' }],
  collections: [
    { id: 'col_1', title: 'Export rollout', repo: 'argo' },
    { id: 'col_2', title: 'Plan of the export', repo: 'argo' },
  ],
})

test('queryWords lower-cases, splits and drops a leading #', () => {
  expect(queryWords('  #534  Export ')).toEqual(['534', 'export'])
  expect(queryWords('   ')).toEqual([])
})

test('textScore: the whole query as a prefix beats words starting words, which beat a substring; every word must match', () => {
  expect(textScore('Export button', 'export')).toBe(300)
  expect(textScore('Fix export button', 'export')).toBe(200)
  expect(textScore('Fix reexport', 'export')).toBe(100)
  expect(textScore('Fix export button', 'export but')).toBe(200)
  expect(textScore('Fix export button', 'export nope')).toBe(0)
  expect(textScore('Spec', 'dark', 'appearance dark')).toBe(100)
  expect(textScore('Anything', '  ')).toBe(0)
})

test('the places come first: a word of a room or a screen names it', () => {
  expect(placesFor('bottleneck')[0]).toEqual({ to: '/limits', name: 'Limits' })
  expect(placesFor('flow')[0]).toEqual({ to: '/work/flow', name: 'Flow' })
  expect(placesFor('queue')[0]).toEqual({ to: '/work/queued', name: 'Queued' })
  expect(placesFor('figures')[0]).toEqual({ to: '/factory', name: 'Figures' })
  expect(placesFor('ottleneck')).toEqual([])
  expect(searchPalette('flow', source([])).places[0]?.name).toBe('Flow')
  expect(searchPalette('', source([])).places).toEqual([])
})

test('an empty query shows the five most recently active open Issues, no collections', () => {
  const issues = [
    ...Array.from({ length: 7 }, (_, i) => issue(i + 1, `Open ${i}`, { updatedAt: `2026-11-0${i + 1}T00:00:00.000Z` })),
    issue(99, 'Closed latest', { state: 'closed', updatedAt: '2026-11-09T00:00:00.000Z' }),
  ]
  const found = searchPalette('  ', source(issues))
  expect(found.issues.map((i) => i.number)).toEqual([7, 6, 5, 4, 3])
  expect(found.collections).toEqual([])
})

test('collections rank by textScore and are found by their whole id', () => {
  expect(searchPalette('export', source([])).collections.map((c) => c.id)).toEqual(['col_1', 'col_2'])
  expect(searchPalette('col_1', source([])).collections.map((c) => c.id)).toEqual(['col_1'])
  expect(searchPalette('#COL_2', source([])).collections.map((c) => c.id)).toEqual(['col_2'])
  expect(searchPalette('col', source([])).collections).toEqual([])
  expect(searchPalette('zzz', source([])).collections).toEqual([])
})

test('a typed number comes back as openNumber; a word and an empty query do not', () => {
  expect(searchPalette('#999', source([])).openNumber).toBe(999)
  expect(searchPalette('12', source([])).openNumber).toBe(12)
  expect(searchPalette('export', source([])).openNumber).toBeNull()
  expect(searchPalette('0', source([])).openNumber).toBeNull()
  expect(searchPalette('', source([])).openNumber).toBeNull()
})

describe('the thing in view', () => {
  test('a peek wins over the page; pages name Issues, artifacts, collections and projects', () => {
    expect(viewOf('/issues/12', {})).toEqual({ type: 'issue', id: '12' })
    expect(viewOf('/work/flow', { peek: 'issues/5' })).toEqual({ type: 'issue', id: '5' })
    expect(viewOf('/issues/12', { peek: 'artifacts/art_1' })).toEqual({ type: 'artifact', id: 'art_1' })
    expect(viewOf('/artifacts/art_1', {})).toEqual({ type: 'artifact', id: 'art_1' })
    expect(pageViewOf('/artifacts/collections/col_1')).toEqual({ type: 'collection', id: 'col_1' })
    expect(pageViewOf('/projects/argo/plan')).toEqual({ type: 'project', name: 'argo' })
    expect(viewOf('/artifacts', {})).toBeNull()
    expect(viewOf('/artifacts/collections', {})).toBeNull()
    expect(viewOf('/', {})).toBeNull()
  })

  const facts = { origin: 'https://console.example.com' }
  const ids = (list: { id: string }[]) => list.map((a) => a.id)

  test('an Issue: link, CLI, Chain only with a known project, Answer only with a waiting item', () => {
    const view = { type: 'issue', id: '12' } as const
    const bare = contextActions(view, facts)
    expect(ids(bare)).toEqual(['context-copy-link', 'context-copy-cli'])
    expect(bare[0]).toMatchObject({ title: 'Copy link to Issue 12', copy: 'https://console.example.com/issues/12' })
    expect(bare[1]).toMatchObject({
      title: 'Copy CLI command: factory issue show 12',
      copy: 'factory issue show 12',
    })
    const full = contextActions(view, { ...facts, repo: 'argo', needItem: 'need_1' })
    expect(ids(full)).toEqual(['context-copy-link', 'context-copy-cli', 'context-chain', 'context-answer'])
    expect(full.map((a) => a.title)).toContain("Open Issue 12's project in Work")
    expect(full.map((a) => a.title)).toContain('Answer Issue 12')
  })

  test('an artifact, a collection (pin state decides the verb) and a project', () => {
    expect(contextActions({ type: 'artifact', id: 'art_1' }, facts).map((a) => a.copy)).toEqual([
      'https://console.example.com/artifacts/art_1',
      'factory artifact show art_1',
    ])
    const collection = { type: 'collection', id: 'col_1' } as const
    expect(contextActions(collection, { ...facts, pinned: false }).map((a) => a.title)).toEqual([
      'Pin collection',
      'Copy link to this collection',
    ])
    expect(contextActions(collection, { ...facts, pinned: true })[0]?.title).toBe('Unpin collection')
    expect(ids(contextActions(collection, facts))).toEqual(['context-copy-link'])
    const project = contextActions({ type: 'project', name: 'argo' }, facts)
    expect(project.map((a) => a.title)).toEqual([
      'Open argo in Work',
      'Copy link to argo',
      'Copy CLI command: factory plan show argo',
    ])
    expect(contextActions(null, facts)).toEqual([])
  })

  test('they are listed on an empty query and ranked by textScore on a query', () => {
    const context = contextActions({ type: 'project', name: 'argo' }, facts)
    const withContext = { ...source([]), context }
    expect(searchPalette('', withContext).context).toHaveLength(3)
    expect(ids(searchPalette('chain', withContext).context)).toEqual(['context-chain'])
    expect(searchPalette('zzz', withContext).context).toEqual([])
    expect(searchPalette('chain', source([])).context).toEqual([])
  })
})

describe('recent items come first', () => {
  const recent = [
    { type: 'issue', id: '3', at: 3 },
    { type: 'artifact', id: 'art_1', at: 2 },
    { type: 'collection', id: 'gone', at: 1 },
    { type: 'issue', id: '404', at: 0 },
  ] as const

  test('they resolve to titles, and one the lists lack keeps its reference', () => {
    const found = searchPalette('', source([issue(3, 'Third')]), recent)
    expect(found.recent.map((r) => r.title)).toEqual(['Third', 'Export button spec', 'Collection gone', 'Issue #404'])
    expect(found.recent.map((r) => r.reference)).toEqual(['#3', 'art_1', 'gone', '#404'])
  })

  test('the Recently active list leaves out Issues already in Recent', () => {
    const issues = [1, 2, 3, 4].map((n) => issue(n, `Open ${n}`, { updatedAt: `2026-11-0${n}T00:00:00.000Z` }))
    const found = searchPalette('', source(issues), recent)
    expect(found.issues.map((i) => i.number)).toEqual([4, 2, 1])
  })

  test('a query lists no recent group, and without recents the list is empty', () => {
    expect(searchPalette('open', source([issue(1, 'Open')]), recent).recent).toEqual([])
    expect(searchPalette('', source([])).recent).toEqual([])
  })
})

describe('words in a text', () => {
  test('the word is taken as the passage writes it, German letters included', () => {
    expect(wordIn('…die Übersicht…', 'übersicht')).toBe('Übersicht')
    expect(wordIn('…die Übersichten…', 'übersicht')).toBeUndefined()
    expect(wordIn('a (b) c', '(b)')).toBe('(b)')
    expect(wordIn('merge window', '-merge window')).toBe('window')
  })

  test('a long line starts shortly before the word, so a narrow row shows it', () => {
    const text = `${'filler '.repeat(20)}then the ledger holds`
    expect(fromWord(text, 'ledger')).toBe('…filler then the ledger holds')
    expect(fromWord('the ledger holds', 'ledger')).toBe('the ledger holds')
    expect(fromWord(text, 'absent')).toBe(text)
    expect(fromWord(`catalogs ${text.replace('ledger', 'log')}`, 'log')).toBe('…filler then the log holds')
  })
})

describe('a closed palette reads nothing', () => {
  const read = (path: string) => readFileSync(join(import.meta.dir, `../src/${path}`), 'utf8')

  test('no page fetches the lists in advance; the open palette asks for what it shows', () => {
    expect(read('components/shell.tsx')).not.toContain('requestIdleCallback')
    expect(read('main.tsx')).not.toContain('preloadRoute')
    const palette = read('components/palette.tsx')
    expect(palette).toContain('useOpenIssueCards(open)')
    expect(palette).toContain('enabled: open')
    expect(palette).not.toContain('useFlow')
  })
})
