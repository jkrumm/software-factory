import { describe, expect, test } from 'bun:test'
import { MarkRef, MarkView } from '@software-factory/contract'
import {
  HOLD_HOURS,
  isProbe,
  markKey,
  markView,
  pageOf,
  pageStatus,
  REOPEN_DAYS,
  stateOf,
  type MarkRecord,
} from '../../src/domains/marks/mark.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import type { Key } from '../../src/kernel/keys.ts'

const AT = new Date('2026-12-19T10:00:00Z')
const facts = (over: Partial<Pick<MarkRecord, 'sentAt' | 'closedAt' | 'disposition'>> = {}) => ({
  sentAt: null,
  closedAt: null,
  disposition: null,
  ...over,
})

describe('stateOf', () => {
  test('a mark is a draft until sent, sent until answered, answered until closed', () => {
    expect(stateOf(facts())).toBe('draft')
    expect(stateOf(facts({ sentAt: AT }))).toBe('sent')
    expect(stateOf(facts({ sentAt: AT, disposition: 'applied' }))).toBe('answered')
    expect(stateOf(facts({ sentAt: AT, disposition: 'applied', closedAt: AT }))).toBe('closed')
    expect(stateOf(facts({ sentAt: AT, closedAt: AT }))).toBe('closed')
  })
})

describe('pageStatus', () => {
  test('pending until closed, then resolved for applied and dismissed for the rest', () => {
    expect(pageStatus(facts())).toBe('pending')
    expect(pageStatus(facts({ sentAt: AT, disposition: 'applied' }))).toBe('pending')
    expect(pageStatus(facts({ sentAt: AT, disposition: 'applied', closedAt: AT }))).toBe('resolved')
    expect(pageStatus(facts({ sentAt: AT, disposition: 'deferred', closedAt: AT }))).toBe('dismissed')
    expect(pageStatus(facts({ sentAt: AT, disposition: 'declined', closedAt: AT }))).toBe('dismissed')
  })
})

describe('markKey', () => {
  const parts = {
    sessionId: 'marksession_1',
    clientAt: 1_766_000_000_000,
    elementPath: 'main > h1',
    comment: 'Too loud',
  }

  test('the same parts give the same key; each part changes it', () => {
    expect(markKey(parts)).toBe(markKey({ ...parts }))
    expect(markKey(parts)).toStartWith('mark:')
    for (const changed of [
      { ...parts, sessionId: 'marksession_2' },
      { ...parts, clientAt: parts.clientAt + 1 },
      { ...parts, elementPath: 'main > h2' },
      { ...parts, comment: 'Too quiet' },
    ])
      expect(markKey(changed)).not.toBe(markKey(parts))
  })
})

describe('pageOf, isProbe, the limits', () => {
  test('the page is the origin and pathname, query and hash left out', () => {
    expect(pageOf('https://example.com:8443/issues/12?tab=log#top')).toEqual({
      origin: 'https://example.com:8443',
      pathname: '/issues/12',
    })
    expect(pageOf('not a url')).toBeNull()
  })

  test('a probe starts with [probe]', () => {
    expect(isProbe('[probe] does the path work')).toBe(true)
    expect(isProbe('  [probe] leading space')).toBe(true)
    expect(isProbe('\n\t[probe] leading tab and newline')).toBe(true)
    expect(isProbe('a real note [probe]')).toBe(false)
    expect(isProbe('\u00a0[probe] behind a no-break space')).toBe(false)
  })

  test('a closed mark reopens within 14 days; a hold lasts 12 hours', () => {
    expect(REOPEN_DAYS).toBe(14)
    expect(HOLD_HOURS).toBe(12)
  })
})

describe('the contract', () => {
  test('a mark ref is mark_<n> or <n>', () => {
    expect(MarkRef.parse('12')).toBe(12)
    expect(MarkRef.parse('mark_12')).toBe(12)
    expect(MarkRef.safeParse('mark_0').success).toBe(false)
    expect(MarkRef.safeParse('issue_12').success).toBe(false)
  })

  test('markView parses as a MarkView', () => {
    const record: MarkRecord = {
      n: 7,
      key: 'mark:abc' as Key,
      sessionId: 'marksession_1',
      repo: 'software-factory',
      url: 'https://example.com/issues?x=1',
      pathname: '/issues',
      comment: 'Too loud',
      element: 'h1',
      elementPath: 'main > h1',
      fullPath: 'html > body > main > h1',
      reactComponents: ['IssuePage', 'Title'],
      sourceFile: 'src/pages/issues.tsx',
      sourceLoc: '12:4',
      boundingBox: { x: 1, y: 2, width: 300, height: 40 },
      viewport: { width: 1800, height: 1200, dpr: 2 },
      payload: {},
      batch: 'batch_1',
      issueId: 'issue_42' as IssueId,
      holder: null,
      thread: null,
      threadMessage: null,
      disposition: 'applied',
      note: 'Smaller now',
      reopens: 3,
      cropBefore: 'crops/7-before.png',
      cropAfter: null,
      refiled: 0,
      lostAt: null,
      createdAt: AT,
      sentAt: AT,
      answeredAt: AT,
      closedAt: null,
      editedAt: null,
      rev: 9,
    }
    const view = MarkView.parse(markView(record))
    expect(view).toMatchObject({
      id: 'mark_7',
      state: 'answered',
      issue: 42,
      reopens: 'mark_3',
      source: { file: 'src/pages/issues.tsx', loc: '12:4' },
      page: { url: 'https://example.com/issues?x=1', pathname: '/issues' },
      crops: { before: 'crops/7-before.png', after: null },
      lost: false,
      sentAt: AT.toISOString(),
    })
    expect(markView({ ...record, sourceFile: null }).source).toBeNull()
  })
})
