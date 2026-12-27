import { describe, expect, test } from 'bun:test'
import { outsideProject, REPLAN_TRIGGERS, replanNote, replanTitle } from '../../src/domains/planning/replan.ts'
import { issueId } from '../../src/kernel/ids.ts'

describe('replanTitle', () => {
  test('names the project', () => expect(replanTitle('app')).toBe('Replan: app'))
})

describe('replanNote', () => {
  test('the note carries the ask and the playbook', () => {
    const note = replanNote({ project: 'app', ask: 'drop the export work' })
    expect(note.startsWith('Replan of project app.\ntrigger: owner\nask: drop the export work')).toBe(true)
    expect(note).toContain('Playbook:')
    expect(note).toContain('factory issue ask')
    expect(note).toContain('factory issue replan')
  })

  test('without an ask there is no ask line', () => {
    expect(replanNote({ project: 'app' })).not.toContain('ask:')
  })

  test('the ask is clipped to 2000 characters', () => {
    const note = replanNote({ project: 'app', ask: 'x'.repeat(5000) })
    expect(note).toContain(`ask: ${'x'.repeat(2000)}\n`)
    expect(note).not.toContain('x'.repeat(2001))
  })

  test('stays well under 4 KB', () => {
    expect(replanNote({ project: 'app' }).length).toBeLessThan(4096)
  })

  test('the triggers', () => expect([...REPLAN_TRIGGERS]).toEqual(['owner', 'stalled', 'held']))
})

describe('outsideProject', () => {
  const [replan, own, closed, other] = [issueId(1), issueId(2), issueId(3), issueId(4)]
  const known = new Map<ReturnType<typeof issueId>, { repo: string; state: 'open' | 'closed' }>([
    [replan, { repo: 'app', state: 'open' }],
    [own, { repo: 'app', state: 'open' }],
    [closed, { repo: 'app', state: 'closed' }],
    [other, { repo: 'lib', state: 'open' }],
  ])
  const gate = (dependents: ReturnType<typeof issueId>[], cancels: ReturnType<typeof issueId>[]) =>
    outsideProject({ replan, repo: 'app', dependents, removals: [], cancels, known })

  test('the project own open Issues pass', () => expect(gate([own], [own])).toEqual([]))
  test('another repo, an unknown Issue and the Replan itself are outside', () => {
    expect(gate([other, issueId(99)], [replan])).toEqual([other, issueId(99), replan])
  })
  test('a closed dependent is outside, a closed cancel target is answered by the cancel', () => {
    expect(gate([closed], [])).toEqual([closed])
    expect(gate([], [closed])).toEqual([])
  })
  test('a removed edge may free another repo Issue only when every head is of the project', () => {
    const free = (issue: ReturnType<typeof issueId>, after: ReturnType<typeof issueId>[]) =>
      outsideProject({ replan, repo: 'app', dependents: [], removals: [{ issue, after }], cancels: [], known })
    expect(free(other, [own])).toEqual([])
    expect(free(other, [own, closed])).toEqual([])
    expect(free(other, [own, other])).toEqual([other])
    expect(free(other, [issueId(99)])).toEqual([other])
    expect(free(other, [])).toEqual([other])
    expect(free(closed, [own])).toEqual([closed])
    expect(free(issueId(99), [own])).toEqual([issueId(99)])
  })
})
