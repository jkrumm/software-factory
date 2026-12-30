import { describe, expect, test } from 'bun:test'
import { listedVerbs, VERB_CALLERS, VERB_DOCS, verbIndex } from '@software-factory/contract'
import { buildBrief, SHOWN_AT_SHIP } from '../../src/domains/leads/brief.ts'
import { issueId } from '../../src/kernel/ids.ts'

// The brief's verbs are the contract's index of the lead's caller class: nothing typed, and no order to read help first.

const agent = { caller: 'agent', docs: VERB_DOCS, callers: VERB_CALLERS } as const
const index = verbIndex(agent).join('\n')

const fixed = {
  issue: { id: issueId(7), number: 7, repo: 'example', title: 'a fixed Issue', kind: 'bug', origin: 'you' },
  attempt: 1,
  worktree: { path: '/w/factory-7-1', branch: 'factory/7-1' },
  notes: [],
  notesMore: 0,
  verbs: index,
}

/** Every optional section that names a verb. */
const full = buildBrief({
  ...fixed,
  issue: { ...fixed.issue, checkpoint: 'gate' },
  checks: { fast: 'make check-fast', full: 'make check', ci: true },
  mergeGuard: true,
  merge: { merger: 'person', rules: [] },
  reopened: { at: new Date(0), reason: 'red again' },
  filedReport: { artifact: 'artifact_1', title: 'findings' },
  light: 'mechanical',
  notesMore: 2,
  notes: [{ at: new Date(0), text: 'a note' }],
})

/** The bytes of the fixed Issue's brief before the index replaced the typed list. */
const BYTES_WITH_THE_TYPED_LIST = 7936

describe('the brief of a home project', () => {
  test('names each member and who merges there', () => {
    const brief = buildBrief({
      ...fixed,
      merge: { rules: [], members: [{ path: 'repos/a', merge: 'person', dependabot: 'factory' }] },
    })
    expect(brief).toContain('repos/a: ordinary changes person, Dependabot factory')
    expect(brief).toContain('factory land --pr <n>')
  })
})

describe("the brief's verbs", () => {
  test('the agent index stands under "# Verbs", before the Issue', () => {
    const brief = buildBrief(fixed)
    const section = brief.slice(brief.indexOf('# Verbs'), brief.indexOf('# This Issue'))
    expect(section).toContain(index)
    expect(section).toContain('--met "Check passed" --result ')
    expect(section).toContain('land --log ')
    expect(section).toContain('arrive as notes')
    expect(section).toContain('read from stdin')
  })

  test("the index line of 'issue ship' names each flag the brief's section on the ship names", () => {
    const line = index.split('\n').find((one) => one.trim().startsWith('issue ship ')) ?? ''
    const flags = [...new Set(SHOWN_AT_SHIP.match(/--[a-z][a-z-]*/g))]
    expect(flags.length).toBeGreaterThanOrEqual(6)
    expect(flags.filter((flag) => !line.includes(flag))).toEqual([])
  })

  test('no order to read help before a call, and no typed background wording for land', () => {
    expect(full).not.toContain("Before a verb's first call")
    expect(full).not.toMatch(/read `factory [^`]*--help/)
    expect(full).toContain('A refused call names its fix.')
    expect(full).not.toContain('in the background with its exit code')
  })

  test("every factory verb the brief names is in the agent index, except where it says the verb is not the lead's", () => {
    const listed = listedVerbs(agent).map((doc) => doc.command)
    const notTheirs = 'not `factory issue new` (403)'
    expect(full).toContain(notTheirs)
    const named = [...full.replace(notTheirs, '').matchAll(/`factory ([^`]+)`/g)].map((match) => match[1] ?? '')
    expect(named.length).toBeGreaterThan(5)
    expect(named.filter((call) => !listed.some((verb) => call === verb || call.startsWith(`${verb} `)))).toEqual([])
  })

  test('a row whose settled lines contradict is one direction ask with a default, not a block', () => {
    expect(full).toContain('cannot both hold')
    expect(full).toContain('factory issue ask --class direction')
    expect(full).toContain('work on what the choice does not touch')
    expect(full).toContain('is for a broken caller contract or work beyond the seat')
  })

  test("the fixed Issue's brief is at most 2,700 bytes over the one with the typed list (the index flags of issue ship, land and signal file take about 250, the section on a change he can see about 250, the one on the sentence of the result about 270)", () => {
    expect(Buffer.byteLength(buildBrief(fixed))).toBeLessThanOrEqual(BYTES_WITH_THE_TYPED_LIST + 2_700)
  })
})
