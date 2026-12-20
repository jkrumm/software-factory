import { describe, expect, test } from 'bun:test'
import { ArtifactList } from '@software-factory/contract'
import { whereWeStandOf } from '../src/lib/where-we-stand.ts'

type Artifact = ArtifactList['artifacts'][number]

/** Parsed, so the fields this lookup does not read take the contract's defaults. */
const artifact = (id: string, createdAt: string, extra: Partial<Artifact> = {}): Artifact =>
  ArtifactList.shape.artifacts.element.parse({
    id,
    issueId: null,
    repo: 'software-factory',
    kind: 'report',
    title: 'Where we stand',
    format: 'view',
    author: 'factory',
    createdAt,
    revisions: [],
    ...extra,
  })

const OLD = '2026-12-01T12:00:00.000Z'
const NEW = '2026-12-20T12:00:00.000Z'

describe('the Where we stand view in the artifact list', () => {
  test('an empty list holds none', () => {
    expect(whereWeStandOf({ artifacts: [] })).toBeNull()
  })

  test('a retired view, a markdown artifact of the title and a view of another title are none of it', () => {
    const artifacts = [
      artifact('retired', NEW, { retiredAt: NEW }),
      artifact('markdown', NEW, { format: 'markdown' }),
      artifact('other', NEW, { title: 'Where we stood' }),
    ]
    expect(whereWeStandOf({ artifacts })).toBeNull()
  })

  test('of two live ones the newest by creation is taken, whatever the list order', () => {
    const artifacts = [artifact('older', OLD), artifact('newer', NEW)]
    expect(whereWeStandOf({ artifacts })).toBe('newer')
    expect(whereWeStandOf({ artifacts: artifacts.toReversed() })).toBe('newer')
  })
})
