import { describe, expect, test } from 'bun:test'
import { type PlacedDocument, type PlanOfFacts, planOf } from '../../src/domains/checkpoints/plan-of.ts'
import { documentIdsIn } from '../../src/kernel/document-refs.ts'

const written = new Date('2026-12-25T12:00:00Z')
const before = (hours: number) => new Date(written.getTime() - hours * 3_600_000)

const document = (over: Partial<PlacedDocument> = {}): PlacedDocument => ({
  id: 'artifact_1',
  title: 'What we found',
  createdAt: written,
  repo: 'basalt-server',
  stated: [],
  issues: [],
  session: null,
  ...over,
})

const facts = (over: Partial<PlanOfFacts> = {}): PlanOfFacts => ({
  issuePlans: new Map(),
  named: new Map(),
  landings: [],
  plans: [
    { id: 'software-factory/see', name: 'See ground', title: 'The factory sees' },
    { id: 'software-factory/talk', name: 'Talk free', title: 'Talk' },
    { id: 'basalt-ui/talk', name: 'Talk free', title: 'Talk in basalt' },
    { id: 'basalt-ui/docs', name: 'Docs', title: 'Docs' },
  ],
  ...over,
})

const productOf = (repo: string) => (repo.startsWith('basalt') ? 'basalt' : repo)
const found = (over: Partial<PlacedDocument>, more: Partial<PlanOfFacts> = {}) =>
  planOf(document(over), facts(more), productOf)

describe('the plan of a document', () => {
  test('stated', () => {
    expect(found({ stated: ['software-factory/see'] }).plans).toEqual([{ plan: 'software-factory/see', how: 'stated' }])
  })

  test('the plan of its Issue or a linked one', () => {
    const issuePlans = new Map([['issue_2', 'software-factory/see']])
    expect(found({ issues: ['issue_1', 'issue_2'] }, { issuePlans }).plans).toEqual([
      { plan: 'software-factory/see', how: 'issue' },
    ])
  })

  test('a plan that names it', () => {
    const named = new Map([['artifact_1', ['software-factory/see', 'basalt-ui/docs']]])
    expect(found({}, { named }).plans).toEqual([
      { plan: 'basalt-ui/docs', how: 'named' },
      { plan: 'software-factory/see', how: 'named' },
    ])
  })

  test('the last plan its session landed within a day before it', () => {
    const landings = [
      { plan: 'software-factory/talk', session: 's', at: before(20) },
      { plan: 'software-factory/see', session: 's', at: before(2) },
      { plan: 'basalt-ui/docs', session: 'other', at: before(1) },
      { plan: 'basalt-ui/talk', session: 's', at: before(-1) },
    ]
    expect(found({ session: 's' }, { landings }).plans).toEqual([{ plan: 'software-factory/see', how: 'session' }])
    const old = [{ plan: 'software-factory/see', session: 's', at: before(25) }]
    expect(found({ session: 's' }, { landings: old }).plans).toEqual([])
    expect(found({}, { landings }).plans).toEqual([])
  })

  test('its name or title of two words or more in the title, whole words', () => {
    expect(found({ title: 'see-ground: what we found' }).plans).toEqual([
      { plan: 'software-factory/see', how: 'title' },
    ])
    expect(found({ title: 'How the factory sees' }).plans).toEqual([{ plan: 'software-factory/see', how: 'title' }])
    expect(found({ title: 'Oversee grounds' }).plans).toEqual([])
    expect(found({ title: 'Docs for all' }).plans).toEqual([])
  })

  test('a title that fits two plans takes none', () => {
    expect(found({ title: 'Talk free, round two' })).toEqual({ plans: [], product: 'basalt' })
  })

  test('two rules that disagree: the earlier one wins', () => {
    const issuePlans = new Map([['issue_1', 'software-factory/talk']])
    const named = new Map([['artifact_1', ['basalt-ui/docs']]])
    const over = { title: 'See ground', issues: ['issue_1'] }
    expect(found(over, { issuePlans, named }).plans).toEqual([{ plan: 'software-factory/talk', how: 'issue' }])
    expect(found(over, { named }).plans).toEqual([{ plan: 'basalt-ui/docs', how: 'named' }])
  })

  test('a document that names a plan of another product belongs to that plan', () => {
    expect(found({ repo: 'basalt-server', title: 'See ground for basalt' })).toEqual({
      plans: [{ plan: 'software-factory/see', how: 'title' }],
      product: null,
    })
  })

  test('without a plan: the product of its repo', () => {
    expect(found({})).toEqual({ plans: [], product: 'basalt' })
    expect(found({ repo: null })).toEqual({ plans: [], product: null })
  })
})

test('a text names documents by id and by address', () => {
  expect(documentIdsIn('see artifact_2 and https://example.com/artifacts/artifact_01a2-9b83-7178, artifact_2 again')).toEqual([
    'artifact_01a2-9b83-7178',
    'artifact_2',
  ])
})
