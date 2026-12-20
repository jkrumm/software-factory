import { describe, expect, test } from 'bun:test'
import { copiesOf, type ListedArtifact, planView, sameSpec, VIEW_REPO, viewFiles } from '../file-views.ts'

const copy = (id: string, over: Partial<ListedArtifact> = {}): ListedArtifact => ({
  id,
  repo: VIEW_REPO,
  title: 'Synthetic view',
  format: 'view',
  retiredAt: null,
  ...over,
})
const spec = '{"version":1,"title":"Synthetic view","blocks":[]}'

describe('planView', () => {
  test('files when no copy exists, also beside other titles, formats and repos', () => {
    const list = [copy('a', { title: 'Another' }), copy('b', { format: 'markdown' }), copy('c', { repo: 'elsewhere' })]
    expect(planView({ title: 'Synthetic view', spec, list, stored: null })).toEqual({ action: 'file' })
  })

  test('keeps the one copy whose content is the file, key order ignored', () => {
    const reordered = '{"blocks":[],"title":"Synthetic view","version":1}'
    expect(planView({ title: 'Synthetic view', spec, list: [copy('a')], stored: reordered })).toEqual({
      action: 'keep',
      id: 'a',
    })
  })

  test('revises the one copy when the file changed', () => {
    const old = '{"version":1,"title":"Synthetic view","blocks":[{}]}'
    expect(planView({ title: 'Synthetic view', spec, list: [copy('a')], stored: old })).toEqual({
      action: 'revise',
      id: 'a',
    })
  })

  test('refuses two live copies and changes nothing', () => {
    const list = [copy('a'), copy('b')]
    expect(planView({ title: 'Synthetic view', spec, list, stored: null })).toEqual({
      action: 'refuse',
      ids: ['a', 'b'],
    })
  })

  test('ignores a retired copy', () => {
    const list = [copy('a', { retiredAt: '2026-12-01T00:00:00.000Z' }), copy('b')]
    expect(copiesOf(list, 'Synthetic view').map((c) => c.id)).toEqual(['b'])
    expect(planView({ title: 'Synthetic view', spec, list: [list[0] as ListedArtifact], stored: null })).toEqual({
      action: 'file',
    })
  })
})

test('sameSpec is false for text that is not JSON', () => {
  expect(sameSpec('not json', spec)).toBe(false)
})

test('every file in config/views passes the contract check', async () => {
  const files = await viewFiles()
  expect(files.length).toBeGreaterThan(0)
  expect(files.filter((f) => !f.ok).map((f) => f.name)).toEqual([])
})
