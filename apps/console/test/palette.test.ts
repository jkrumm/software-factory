import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { queryWords } from '../src/lib/highlight.ts'
import {
  type IssueEntry,
  commentRows,
  contextActions,
  documentRows,
  fromWord,
  issueScore,
  MAX_COMMENTS,
  MAX_DOCUMENTS,
  type SearchHit,
  wordIn,
  MAX_ISSUES,
  type PaletteSource,
  pageViewOf,
  searchPalette,
  textScore,
  viewOf,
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
  projects: [{ name: 'argo', open: 3 }],
  artifacts: [{ id: 'art_1', title: 'Export button spec', kind: 'spec' }],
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

test('issueScore: the exact number first, a number prefix next, then the title', () => {
  const a = issue(534, 'Palette finds issues')
  expect(issueScore(a, '534')).toBe(1000)
  expect(issueScore(a, '#534')).toBe(1000)
  expect(issueScore(a, '53')).toBe(400)
  expect(issueScore(a, '9')).toBe(0)
  expect(issueScore(issue(1, 'Build 534 things'), '534')).toBe(200)
  expect(issueScore(a, 'palette')).toBe(300)
})

test('a number finds its Issue first, even when other titles mention it', () => {
  const found = searchPalette(
    '#534',
    source([issue(7, 'Rework 534 handling'), issue(534, 'Palette'), issue(5341, 'x')]),
  )
  expect(found.issues.map((i) => i.number)).toEqual([534, 5341, 7])
})

test('words rank by prefix, then word start, then substring, and equal scores keep the API order', () => {
  const found = searchPalette(
    'export',
    source([
      issue(1, 'Fix reexport'),
      issue(2, 'Fix export button'),
      issue(3, 'Export report'),
      issue(4, 'Export again'),
      issue(5, 'Unrelated'),
    ]),
  )
  expect(found.issues.map((i) => i.number)).toEqual([3, 4, 2, 1])
})

test('at most eight Issues are listed', () => {
  const many = Array.from({ length: 11 }, (_, i) => issue(i + 1, `Export ${i}`))
  expect(searchPalette('export', source(many)).issues).toHaveLength(MAX_ISSUES)
})

test('a query also finds projects and artifacts, each by its own words', () => {
  const found = searchPalette('arg', source([]))
  expect(found.projects.map((p) => p.name)).toEqual(['argo'])
  expect(searchPalette('spec', source([])).artifacts.map((a) => a.id)).toEqual(['art_1'])
  expect(searchPalette('art_1', source([])).artifacts).toHaveLength(1)
  expect(searchPalette('zzz', source([issue(1, 'a')]))).toMatchObject({ issues: [], projects: [] })
})

test('an empty query shows the five most recently active open Issues, no projects or artifacts', () => {
  const issues = [
    ...Array.from({ length: 7 }, (_, i) => issue(i + 1, `Open ${i}`, { updatedAt: `2026-11-0${i + 1}T00:00:00.000Z` })),
    issue(99, 'Closed latest', { state: 'closed', updatedAt: '2026-11-09T00:00:00.000Z' }),
  ]
  const found = searchPalette('  ', source(issues))
  expect(found.issues.map((i) => i.number)).toEqual([7, 6, 5, 4, 3])
  expect(found.projects).toEqual([])
  expect(found.artifacts).toEqual([])
})

test('a word found only inside an id lists no artifact or collection; the whole id still finds it', () => {
  expect(searchPalette('col', source([])).collections).toEqual([])
  expect(searchPalette('_1', source([])).collections).toEqual([])
  expect(searchPalette('art', source([])).artifacts).toEqual([])
  expect(searchPalette('_1', source([])).artifacts).toEqual([])
  expect(searchPalette('col_1', source([])).collections.map((c) => c.id)).toEqual(['col_1'])
  expect(searchPalette('#COL_2', source([])).collections.map((c) => c.id)).toEqual(['col_2'])
  expect(searchPalette('ART_1', source([])).artifacts.map((a) => a.id)).toEqual(['art_1'])
})

test('collections rank by textScore like artifacts and are found by id', () => {
  expect(searchPalette('export', source([])).collections.map((c) => c.id)).toEqual(['col_1', 'col_2'])
  expect(searchPalette('col_2', source([])).collections.map((c) => c.id)).toEqual(['col_2'])
  expect(searchPalette('zzz', source([])).collections).toEqual([])
})

test("a project's whole name puts the project first, ahead of Issues whose titles start with it", () => {
  const titled = source([issue(9, "Argo's master gets the same protection")])
  expect(searchPalette('argo', titled).projectFirst).toBe(true)
  expect(searchPalette('ARGO ', titled).projectFirst).toBe(true)
  expect(searchPalette('arg', titled).projectFirst).toBe(false)
  expect(searchPalette('argo master', titled).projectFirst).toBe(false)
  expect(searchPalette('', titled).projectFirst).toBe(false)
})

test('a number no listed Issue has comes back as openNumber; a listed one and a word do not', () => {
  expect(searchPalette('#999', source([issue(7, 'x')])).openNumber).toBe(999)
  expect(searchPalette('12', source([])).openNumber).toBe(12)
  expect(searchPalette('7', source([issue(7, 'x')])).openNumber).toBeNull()
  expect(searchPalette('export', source([])).openNumber).toBeNull()
  expect(searchPalette('0', source([])).openNumber).toBeNull()
  expect(searchPalette('', source([])).openNumber).toBeNull()
})

describe('the thing in view', () => {
  test('a peek wins over the page; pages name Issues, artifacts, collections and projects', () => {
    expect(viewOf('/issues/12', {})).toEqual({ type: 'issue', id: '12' })
    expect(viewOf('/flow', { peek: 'issues/5' })).toEqual({ type: 'issue', id: '5' })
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

describe('documents by their text', () => {
  const hit = (id: string, over: Partial<SearchHit> = {}): SearchHit => ({
    id,
    title: `Title ${id}`,
    kind: 'report',
    issueId: null,
    product: 'Argo',
    createdAt: '2026-12-01T10:00:00.000Z',
    retired: false,
    inText: true,
    passage: '…the Übersicht of the merge window…',
    comment: null,
    ...over,
  })
  const said = (quote: string, author: 'owner' | 'lead' = 'owner') => ({
    id: `note_${quote}`,
    revision: 1,
    quote,
    path: null,
    author,
    comment: 'Too slow',
    at: '2026-12-21T09:00:00.000Z',
    disposition: null,
    answer: null,
  })

  test('the word is taken as the passage writes it, German letters included', () => {
    expect(wordIn('…die Übersicht…', 'übersicht')).toBe('Übersicht')
    expect(wordIn('…die Übersichten…', 'übersicht')).toBeUndefined()
    expect(wordIn('a (b) c', '(b)')).toBe('(b)')
    expect(wordIn('merge window', '-merge window')).toBe('window')
  })

  test('a document is still found by its whole id, and no word of an id lists it', () => {
    const artifacts = [{ id: 'artifact_0199abc', title: 'Ledger', kind: 'report' as const, retired: false }]
    expect(documentRows('artifact_0199abc', artifacts, []).map((row) => row.id)).toEqual(['artifact_0199abc'])
    expect(documentRows('art', artifacts, [])).toEqual([])
  })

  test('a long line starts shortly before the word, so a narrow row shows it', () => {
    const text = `${'filler '.repeat(20)}then the ledger holds`
    expect(fromWord(text, 'ledger')).toBe('…filler then the ledger holds')
    expect(fromWord('the ledger holds', 'ledger')).toBe('the ledger holds')
    expect(fromWord(text, 'absent')).toBe(text)
    expect(fromWord(`catalogs ${text.replace('ledger', 'log')}`, 'log')).toBe('…filler then the log holds')
  })

  test('a title that starts with the words leads, then the text search keeps its order', () => {
    const rows = documentRows(
      'merge',
      [{ id: 'art_t', title: 'Merge rules', kind: 'report' }],
      [hit('art_a'), hit('art_t')],
    )
    expect(rows.map((row) => row.id)).toEqual(['art_t', 'art_a'])
    expect(rows[1]).toMatchObject({ product: 'Argo', at: 'merge' })
  })

  test("a hit only his comment made is no document row; a lead's comment leaves it one", () => {
    const rows = documentRows(
      'slow',
      [],
      [
        hit('art_mine', { inText: false, comment: said('x') }),
        hit('art_lead', { inText: false, comment: said('x', 'lead') }),
      ],
    )
    expect(rows.map((row) => row.id)).toEqual(['art_lead'])
  })

  test('at most eight documents and four comments; a picture has no passage to open at', () => {
    const many = Array.from({ length: 12 }, (_, i) => hit(`art_${i}`, { comment: said(`quote ${i}`) }))
    expect(documentRows('merge', [], many)).toHaveLength(MAX_DOCUMENTS)
    expect(commentRows('slow', many)).toHaveLength(MAX_COMMENTS)
    expect(commentRows('slow', many)[0]).toMatchObject({ document: 'art_0', at: 'quote 0', comment: 'Too slow' })
    expect(commentRows('slow', [hit('a', { comment: said('Image 2: page') })])[0]?.at).toBeUndefined()
    expect(commentRows('slow', [hit('a', { comment: said('x', 'lead') })])).toEqual([])
    expect(
      commentRows('slow', [hit('a', { comment: { ...said('The title'), path: 'global' } })])[0]?.at,
    ).toBeUndefined()
  })
})

describe('the palette has its lists before it is opened', () => {
  const shell = readFileSync(join(import.meta.dir, '../src/components/shell.tsx'), 'utf8')

  // the search row is the shell's and takes no hover handler: the idle fetch is the one that has the palette ready
  test('its data is fetched when the page is idle, and watched only while it is open', () => {
    const palette = readFileSync(join(import.meta.dir, '../src/components/palette.tsx'), 'utf8')
    expect(shell).toContain('requestIdleCallback(load')
    expect(shell).toContain('setTimeout(prefetchPalette, PALETTE_PREFETCH_DELAY_MS)')
    expect(palette).toContain('useIssueCards(open)')
    expect(palette).toContain('usePaletteArtifacts(open)')
    expect(palette).toContain('enabled: open')
  })
})
