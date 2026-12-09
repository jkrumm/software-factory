import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { imageRefs, readSubmission } from '../../src/domains/checkpoints/artifact.ts'
import { picturesRefusal } from '../../src/domains/checkpoints/pictures.ts'

const fixture = (name: string): string =>
  readFileSync(
    join(import.meta.dir, '..', '..', '..', '..', 'packages', 'contract', 'test', 'fixtures', 'view', `${name}.json`),
    'utf8',
  )

describe('an artifact of the format view', () => {
  test('a Report with a valid spec is read as a view', () => {
    expect(
      readSubmission({ kind: 'report', title: 'T', contentFormat: 'view', content: fixture('valid') }),
    ).toMatchObject({
      ok: true,
      value: { format: 'view', kind: 'report' },
    })
  })

  test('a broken spec is refused with the path of each problem', () => {
    const read = readSubmission({ kind: 'report', title: 'T', contentFormat: 'view', content: fixture('broken') })
    if (read.ok) throw new Error('the broken spec was accepted')
    expect(
      read.error.fields.some((field) => field.includes('blocks.1.stats.0.value.read') && field.includes('read.kpis')),
    ).toBe(true)
    expect(read.error.fields.some((field) => field.includes('blocks.4.block'))).toBe(true)
  })

  test('text that is not JSON is refused', () => {
    const read = readSubmission({ kind: 'report', title: 'T', contentFormat: 'view', content: '# a heading' })
    expect(!read.ok && read.error.fields.join()).toContain('not JSON')
  })

  test('only a Report is a view', () => {
    const read = readSubmission({ kind: 'spec', title: 'T', contentFormat: 'view', content: fixture('valid') })
    expect(!read.ok && read.error.fields.join()).toContain('only a Report is a view')
  })

  test('it has no pictures to load', () => {
    expect(imageRefs(fixture('valid'), 'view')).toEqual([])
    expect(picturesRefusal(fixture('valid'), 'view', [], new Date())).toBeNull()
  })
})
