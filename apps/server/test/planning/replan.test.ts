import { describe, expect, test } from 'bun:test'
import {
  outsideProject,
  REPLAN_TRIGGERS,
  replanNote,
  replanTitle,
  stalledReplanProjects,
} from '../../src/domains/planning/replan.ts'
import { issueId } from '../../src/kernel/ids.ts'

describe('stalledReplanProjects', () => {
  const projects = [
    { name: 'dotfiles', repo: '/src/dotfiles' },
    { name: 'software-factory', repo: '/src/software-factory' },
  ]
  const names = (head: Parameters<typeof stalledReplanProjects>[0]) =>
    stalledReplanProjects(head, projects).map((project) => project.name)

  test('rows waiting in another plan, nothing in its own repo: the Replan goes to that plan only', () => {
    const head = {
      repo: 'dotfiles',
      heldIssues: [],
      heldRows: [{ row: 'software-factory:ren-read-owner-load', after: ['issue_3674'] }],
    }
    expect(names(head)).toEqual(['software-factory'])
  })

  test('Issues waiting in its own repo keep the head project in, with the plans of its rows', () => {
    const head = {
      repo: 'dotfiles',
      heldIssues: [{ issue: 'issue_9', after: ['issue_3674'] }],
      heldRows: [{ row: 'software-factory:ren-read-owner-load', after: ['issue_3674'] }],
    }
    expect(names(head)).toEqual(['dotfiles', 'software-factory'])
  })

  test('rows in its own plan go to its own project, as before', () => {
    const head = { repo: 'dotfiles', heldIssues: [], heldRows: [{ row: 'dotfiles:next', after: ['issue_1'] }] }
    expect(names(head)).toEqual(['dotfiles'])
  })

  test('a head with nothing behind it files nowhere', () => {
    expect(names({ repo: 'dotfiles', heldIssues: [], heldRows: [] })).toEqual([])
  })
})

describe('replanTitle', () => {
  test('names the project', () => expect(replanTitle('app')).toBe('Replan: app'))
})

describe('replanNote', () => {
  test('an owner Replan carries the ask and the playbook', () => {
    const note = replanNote({ project: 'app', trigger: 'owner', ask: 'drop the export work' })
    expect(note.startsWith('Replan of project app.\ntrigger: owner\nask: drop the export work')).toBe(true)
    expect(note).toContain('Playbook:')
    expect(note).toContain('factory issue ask')
    expect(note).toContain('factory issue replan')
    expect(note).not.toContain('stalled head')
  })

  test("a waiting row of another project is labelled as that plan's", () => {
    const note = replanNote({
      project: 'dotfiles',
      trigger: 'stalled',
      stalled: {
        issue: 'issue_3674',
        title: 'head',
        since: '2026-11-29T00:00:00.000Z',
        until: null,
        owner: { kind: 'errand', id: 'errand_1', title: 'Sign in' },
        held: 1,
        heldIssues: [],
        heldRows: [
          { row: 'dotfiles:mine', after: ['issue_3674'] },
          { row: 'software-factory:ren-read-owner-load', after: ['issue_3674'] },
        ],
      },
    })
    expect(note).toContain('waiting row: dotfiles:mine, after issue_3674\n')
    expect(note).toContain(
      "waiting row: software-factory:ren-read-owner-load, after issue_3674 (another project's plan: not this Replan's to edit)",
    )
  })

  test('without an ask there is no ask line', () => {
    expect(replanNote({ project: 'app', trigger: 'owner' })).not.toContain('ask:')
  })

  test('the ask is clipped to 2000 characters', () => {
    const note = replanNote({ project: 'app', trigger: 'owner', ask: 'x'.repeat(5000) })
    expect(note).toContain(`ask: ${'x'.repeat(2000)}\n`)
    expect(note).not.toContain('x'.repeat(2001))
  })

  test('a stalled Replan names the chain head', () => {
    const note = replanNote({
      project: 'app',
      trigger: 'stalled',
      stalled: {
        issue: 'issue_4',
        title: 'Wait',
        since: '2026-11-10T00:00:00.000Z',
        until: '2026-11-11T00:00:00.000Z',
        held: 3,
        heldIssues: [
          { issue: 'issue_5', after: ['issue_4'] },
          { issue: 'issue_6', after: ['issue_5', 'issue_9'] },
          { issue: 'issue_7', after: [] },
        ],
      },
    })
    expect(note).toContain('trigger: stalled')
    expect(note).toContain('stalled head: issue_4')
    expect(note).toContain('waiting behind it: 3')
    expect(note).toContain('waiting issue: issue_5, waits directly on issue_4')
    expect(note).toContain('waiting issue: issue_6, waits directly on issue_5, issue_9')
    expect(note).toContain('waiting issue: issue_7, waits directly on nothing stored')
  })

  test('stays well under 4 KB', () => {
    expect(replanNote({ project: 'app', trigger: 'owner' }).length).toBeLessThan(4096)
  })

  test('the triggers', () => expect([...REPLAN_TRIGGERS]).toEqual(['owner', 'stalled', 'held']))

  test('a held note names each held row and what holds it', () => {
    const note = replanNote({
      project: 'app',
      trigger: 'held',
      held: [{ row: 'app:b', by: [{ row: 'app:a', issue: 'issue_1', outcome: 'dropped' }] }],
    })
    expect(note).toContain('trigger: held')
    expect(note).toContain('held row: app:b (after_needs shipped), held by app:a (issue_1 closed dropped)')
  })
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
