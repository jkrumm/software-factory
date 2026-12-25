import { expect, test } from 'bun:test'
import { answeredPlace } from '../../src/app/checkpoints-places.ts'
import { readDoc } from '../../src/domains/checkpoints/place.ts'
import type { AnnotationRecord } from '../../src/domains/checkpoints/ports.ts'

const annotation = {
  quote: 'Rows wait here.',
  occurrence: null,
  prefix: null,
  suffix: null,
  image: null,
  revision: 1,
  place: null,
} as unknown as AnnotationRecord

const noticeFor = (path: string): string | null =>
  answeredPlace({ ...annotation, path }, new Map([[2, readDoc('# Plan\n\n## Build\n\nNew text.', 'markdown')]]), 2, {
    disposition: 'declined',
    now: 'words not there',
  }).notice

test('a missed --now names only a heading the newest revision has', () => {
  expect(noticeFor('Plan > Queue')).toContain('the nearest heading is "Plan"')
  expect(noticeFor('Plan > build > Queue')).toContain('the nearest heading is "Build"')
  expect(noticeFor('global')).toContain('the nearest heading is "Plan"')
})
