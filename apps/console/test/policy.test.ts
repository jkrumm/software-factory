// scans: apps/console/src/queries/
import { CHANGE_KINDS, changeGroup } from '@software-factory/contract'
import { describe, expect, test } from 'bun:test'
import {
  affected,
  AGGREGATE_ROOTS,
  altersNow,
  issueNumber,
  safeToReload,
  STREAM_ROOTS,
  unlessMissing,
  type Change,
  threadsMoved,
  UNPACED,
} from '../src/lib/policy.ts'
import { DUE_ROOTS, PACED_ROOTS } from '../src/lib/live.ts'

test('a read whose last answer was a 404 stops polling', () => {
  expect(unlessMissing(15_000, 404)).toBe(false)
  expect(unlessMissing(60_000, 500)).toBe(60_000)
  expect(unlessMissing(15_000, null)).toBe(15_000)
})

test('a reload waits while a field has focus or a textarea holds a draft', () => {
  expect(safeToReload(null, false)).toBe(true)
  expect(safeToReload({ tagName: 'BODY', isContentEditable: false }, false)).toBe(true)
  expect(safeToReload({ tagName: 'BUTTON', isContentEditable: false }, false)).toBe(true)
  expect(safeToReload({ tagName: 'INPUT', isContentEditable: false }, false)).toBe(false)
  expect(safeToReload({ tagName: 'TEXTAREA', isContentEditable: false }, false)).toBe(false)
  expect(safeToReload({ tagName: 'DIV', isContentEditable: true }, false)).toBe(false)
  expect(safeToReload(null, true)).toBe(false)
})

test('every root the stream feeds has a pace or is read at once on purpose', () => {
  const homes = (root: string) =>
    [DUE_ROOTS.has(root), PACED_ROOTS.has(root), UNPACED.has(root), root === 'at-work'].filter(Boolean).length
  // a root in none is read at every change: give it a pace in PACE_MS or a line in UNPACED
  expect(STREAM_ROOTS.filter((root) => homes(root) !== 1)).toEqual([])
  expect([...UNPACED].filter((root) => !STREAM_ROOTS.includes(root))).toEqual([])
})

describe('affected', () => {
  const keys = {
    needs: ['needs'],
    cards: ['issue-cards'],
    chain: ['chain'],
    pulse: ['pulse'],
    errands: ['errands'],
    kpis: ['kpis', 7],
    friction: ['friction', 7],
    classes: ['agents'],
    issue12: ['issue', '12'],
    issue13: ['issue', 'issue_13'],
    decisionA: ['decision', 'dec_a'],
    decisionB: ['decision', 'dec_b'],
    artifactA: ['artifact', 'art_a', 'latest'],
    artifactB: ['artifact', 'art_b', 3],
  } as const
  const hits = (change: Change) =>
    Object.entries(keys)
      .filter(([, key]) => affected(change)(key))
      .map(([name]) => name)

  test('an Issue event alters the lists, the aggregates and its own page, not another Issue', () => {
    const names = hits({ kind: 'issue', ref: 'issue_12' })
    expect(names).toContain('needs')
    expect(names).toContain('chain')
    expect(names).toContain('pulse')
    expect(names).toContain('kpis')
    expect(names).toContain('issue12')
    expect(names).not.toContain('issue13')
    expect(names).not.toContain('errands')
  })

  test('the Issue titles are refetched by an Issue change, not by a hook event', () => {
    expect(hits({ kind: 'issue', ref: 'issue_12' })).toContain('cards')
    expect(hits({ kind: 'session', ref: 'issue_12' })).not.toContain('cards')
  })

  test('a session event leaves needs, chain and the pulse alone', () => {
    const names = hits({ kind: 'session', ref: 'issue_13' })
    expect(names).toEqual(expect.arrayContaining(['issue13', 'kpis', 'friction']))
    expect(names).not.toContain('needs')
    expect(names).not.toContain('chain')
    expect(names).not.toContain('pulse')
    expect(names).not.toContain('issue12')
    expect(names).not.toContain('artifactA')
  })

  test('a Decision answered alters needs and that Decision, not another', () => {
    const names = hits({ kind: 'decision', ref: 'issue_12', detail: { decision: 'dec_a' } })
    expect(names).toContain('needs')
    expect(names).toContain('decisionA')
    expect(names).not.toContain('decisionB')
    expect(names).not.toContain('artifactA')
  })

  test('an artifact change names its artifact; one that names none alters every artifact', () => {
    expect(hits({ kind: 'artifact', ref: 'issue_12', detail: { artifact: 'art_b' } })).toEqual(
      expect.arrayContaining(['artifactB', 'needs', 'issue12']),
    )
    expect(hits({ kind: 'artifact', ref: 'issue_12', detail: { artifact: 'art_b' } })).not.toContain('artifactA')
    expect(hits({ kind: 'artifact', ref: null })).toEqual(expect.arrayContaining(['artifactA', 'artifactB']))
  })

  test('the older artifact pages are read again for an artifact change only', () => {
    const older = ['artifact-list', 'older', 'artifact_1']
    expect(affected({ kind: 'artifact', ref: 'artifact_2' })(older)).toBe(true)
    expect(affected({ kind: 'issue', ref: 'issue_1' })(older)).toBe(false)
    expect(affected({ kind: 'issue', ref: 'issue_1' })(['artifact-list'])).toBe(true)
  })

  test('an Errand alters the Errands and needs', () => {
    const names = hits({ kind: 'errand', ref: null, detail: { errand: 'e1' } })
    expect(names).toEqual(expect.arrayContaining(['errands', 'needs']))
    expect(names).toEqual(expect.arrayContaining(['issue12', 'issue13']))
  })

  test('the readings the stream does not carry are not pushed, so no change can refetch them', () => {
    for (const root of ['since', 'project-setup', 'throughput', 'week-spend', 'story', 'screen', 'artifact-view']) {
      expect(STREAM_ROOTS).not.toContain(root)
    }
  })

  test('a reading of the host or an account alters the reads drawn from it, and no list of Issues', () => {
    const load = { kind: 'place', ref: null, subject: 'load' }
    const account = { kind: 'place', ref: null, subject: 'account' }
    for (const root of ['places', 'host', 'machine-use']) {
      expect(affected(load)([root])).toBe(true)
      expect(affected(account)([root])).toBe(false)
    }
    expect(affected(account)(['accounts'])).toBe(true)
    for (const root of ['needs', 'yours', 'settled', 'look-at']) {
      expect(affected(load)([root])).toBe(false)
      expect(affected(account)([root])).toBe(false)
    }
  })

  test('every kind has a group, and what the server drops needs for reads it again', () => {
    for (const kind of CHANGE_KINDS) expect(changeGroup(kind, kind === 'place' ? 'load' : null)).not.toBeNull()
    for (const change of [
      { kind: 'queue', subject: 'next', ref: null },
      { kind: 'plan', subject: 'status', ref: null },
      { kind: 'agent', subject: 'team', ref: null },
    ])
      expect(affected(change)(['needs'])).toBe(true)
    expect(affected({ kind: 'agent', subject: 'step', ref: null })(['needs'])).toBe(false)
  })

  test('the counts move with the queue and the host, not with a plan or an agent', () => {
    expect(altersNow({ kind: 'queue', ref: null })).toBe(true)
    expect(altersNow({ kind: 'place', subject: 'load', ref: null })).toBe(true)
    for (const kind of ['plan', 'agent', 'session']) expect(altersNow({ kind, ref: null })).toBe(false)
  })

  test('a change of a kind this bundle does not know alters everything', () => {
    expect(hits({ kind: 'banana', ref: null }).sort()).toEqual(Object.keys(keys).sort())
  })

  test('the aggregates are the slow tier; an Issue id is read with or without its prefix', () => {
    expect(STREAM_ROOTS).toEqual(expect.arrayContaining(AGGREGATE_ROOTS))
    expect(AGGREGATE_ROOTS).toContain('kpis')
    expect(AGGREGATE_ROOTS).not.toContain('needs')
    expect(issueNumber('issue_12')).toBe(12)
    expect(issueNumber('12')).toBe(12)
    expect(issueNumber('abc')).toBeNull()
    expect(issueNumber(null)).toBeNull()
  })

  test('every root a stream-fed query is declared with has its row', async () => {
    const dir = new URL('../src/queries/', import.meta.url).pathname
    const declared = new Set<string>()
    for await (const file of new Bun.Glob('*.ts').scan(dir)) {
      const source = await Bun.file(dir + file).text()
      for (const block of source.split(/liveQuery\(/).slice(1)) {
        const root = /queryKey: \['([a-z-]+)'/.exec(block)?.[1]
        const freshness =
          /\b(streamFed|streamFedUnlessMissing|streamInvalidated|debounced|every(Minute|HalfMinute|FiveSeconds)|stored)\b|\bfed(Minutely)?\(|class: 'pushed'/.exec(
            block.split(/\n(?:export )?(?:const|function) /)[0] ?? '',
          )
        if (root && freshness) declared.add(root)
      }
    }
    expect([...declared].sort()).toEqual([...STREAM_ROOTS].sort())
  })
})

describe('a hook of a chat’s agent', () => {
  const hook = { kind: 'thread', subject: 'agent', ref: null, detail: { thread: 4 } }
  const word = { kind: 'thread', subject: 'mark', ref: null, detail: {} }

  test('reads no chat at once, a word of the chat does', () => {
    for (const root of ['thread', 'thread-notes', 'thread-tiers', 'plan-words', 'talk-marks']) {
      expect(affected(hook)([root, 4])).toBe(false)
      expect(affected(word)([root, 4])).toBe(true)
    }
    expect(threadsMoved(hook)).toBe(false)
    expect(threadsMoved(word)).toBe(true)
  })

  test('Yours reads again for a word of a chat, whose open question is a matter', () => {
    expect(affected(word)(['yours'])).toBe(true)
    expect(affected(hook)(['yours'])).toBe(false)
  })
})
