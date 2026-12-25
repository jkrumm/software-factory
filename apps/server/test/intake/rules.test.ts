import { describe, expect, test } from 'bun:test'
import type { Signal } from '@software-factory/contract'
import type { OpenIssue, Received, RepoSignals } from '../../src/domains/intake/model.ts'
import {
  drillCaseOf,
  fingerprintOf,
  runIdsOf,
  runOfUrl,
  sameVersions,
  versionsOf,
  statesAcceptance,
  gate,
  groupOf,
  hears,
  issueKindOf,
  matchOpen,
  originOf,
  overlap,
} from '../../src/domains/intake/rules.ts'
import type { IssueId } from '../../src/kernel/ids.ts'

const signal = (over: Partial<Signal> = {}): Signal => ({
  source: 'kuma',
  kind: 'alert',
  origin: 'infrastructure',
  trust: 'machine',
  repo: 'vps',
  fingerprint: 'f',
  title: 'vps is down',
  text: '',
  link: null,
  probe: false,
  ...over,
})

const project = (over: Partial<RepoSignals> = {}): RepoSignals => ({
  repo: 'vps',
  work: false,
  host: null,
  sources: [],
  github: null,
  launchd: [],
  heal: [],
  ...over,
})

describe('gate: who may put work in which repo', () => {
  test('a work repo hears the owner only', () => {
    const work = project({ repo: 'chat', work: true })
    expect(gate(signal({ repo: 'chat' }), work)).toMatchObject({ pass: false, detail: 'work_repo' })
    expect(gate(signal({ repo: 'chat', trust: 'agent', source: 'agent:chat' }), work)).toMatchObject({
      pass: false,
      detail: 'work_repo',
    })
    expect(gate(signal({ repo: 'chat', trust: 'owner', source: 'owner' }), work)).toEqual({ pass: true })
  })

  test("a work repo whose file opted in hears the hygiene loop's agent signal, and no other trust", () => {
    const work = project({ repo: 'chat', work: true, hygieneOnly: true })
    const agent = signal({ repo: 'chat', trust: 'agent', source: 'agent:chat' })
    expect(gate(agent, work, false, true)).toEqual({ pass: true })
    expect(gate(agent, work)).toMatchObject({ pass: false, detail: 'work_repo' })
    expect(gate(signal({ repo: 'chat' }), work, false, true)).toMatchObject({ pass: false, detail: 'work_repo' })
    expect(gate(signal({ repo: 'chat', trust: 'outside', source: 'github' }), work, false, true)).toMatchObject({
      pass: false,
      detail: 'work_repo',
    })
  })

  test('an unknown repo and a missing repo hear no one', () => {
    expect(gate(signal(), null)).toMatchObject({ pass: false, detail: 'no_project' })
    expect(gate(signal({ repo: null }), null)).toMatchObject({ pass: false, detail: 'no_repo' })
  })

  test('a project hears the sources its signals list; the door comes by route', () => {
    const listed = project({ sources: ['github'] })
    expect(gate(signal({ source: 'github' }), listed)).toEqual({ pass: true })
    expect(gate(signal({ source: 'launchd' }), listed)).toMatchObject({ pass: false, detail: 'not_listened' })
    expect(hears(project(), 'kuma')).toBe(true)
    expect(hears(project(), 'checks')).toBe(false)
  })

  test('the owner and agents are never gated by signals', () => {
    expect(gate(signal({ trust: 'owner', source: 'owner', kind: 'request' }), project())).toEqual({ pass: true })
    expect(gate(signal({ trust: 'agent', source: 'agent:vps', kind: 'request' }), project())).toEqual({ pass: true })
  })
})

describe("matching a person's signal against open Issues", () => {
  const open = (id: number, title: string): OpenIssue => ({
    id: `issue_${id}` as IssueId,
    title,
    kind: 'bug',
    state: 'queued',
  })

  test('overlap counts the words two titles share', () => {
    expect(overlap('the login page crashes on submit', 'login page crashes on submit')).toBeGreaterThan(0.8)
    expect(overlap('fix the login page', 'rotate the backup keys')).toBe(0)
  })

  test('one clear match, nothing near, or unsure', () => {
    const issues = [open(1, 'login page crashes on submit'), open(2, 'rotate the backup keys')]
    expect(matchOpen('login page crashes on submit again', issues)).toMatchObject({
      kind: 'match',
      issue: { id: 'issue_1' },
    })
    expect(matchOpen('add dark mode to settings', issues)).toEqual({ kind: 'none' })
    expect(matchOpen('login crashes', issues)).toMatchObject({ kind: 'unsure' })
  })

  test('the Actions runs a text names: a run link or "run <id>" of eight digits or more, each once', () => {
    expect(
      runIdsOf('fails (run 50750499110, hover); see https://github.com/o/r/actions/runs/50750499110/job/9'),
    ).toEqual(['50750499110'])
    expect(runIdsOf('Run #50750499111 and run 12345678')).toEqual(['50750499111', '12345678'])
    expect(runIdsOf('rerun 2 times, run 42, commit 6214b49a3')).toEqual([])
    expect(runOfUrl('https://github.com/o/r/actions/runs/77/job/5')).toBe('77')
    expect(runOfUrl('https://github.com/o/r/pull/77')).toBeNull()
  })

  test('a drill title names its case, lower-cased; any other title names none', () => {
    expect(drillCaseOf('Drill: deploy killed half way failed')).toBe('deploy killed half way')
    expect(drillCaseOf('Drill: Deploy-Lock held failed')).toBe('deploy-lock held')
    expect(drillCaseOf('Drill: deploy killed half way')).toBeNull()
    expect(drillCaseOf('the drill failed on Monday')).toBeNull()
  })

  test('two Issues that match equally well are unsure, never a coin flip', () => {
    const issues = [open(1, 'login page crashes on submit'), open(2, 'login page crashes on submit')]
    expect(matchOpen('login page crashes on submit', issues).kind).toBe('unsure')
  })
})

describe('correlation, origin and kind', () => {
  const topology = {
    hostOfRepo: new Map([['vps', 'vps']]),
    hostOfListed: new Map([['listed', 'vps']]),
    hosts: new Set(['vps', 'homelab', 'macmini']),
  }
  const none = { host: null }
  const received = (over: Partial<Signal>, subject = 'm'): Received => ({
    signal: signal(over),
    alert: { subject, event: 'e', status: 'down', facts: {} },
  })

  test("Kuma and HyperDX sit on their repo's host", () => {
    expect(groupOf(topology, received({ source: 'kuma' }), 'vps', none)).toBe('host:vps')
    expect(groupOf(topology, received({ source: 'hyperdx' }), 'vps', none)).toBe('host:vps')
    expect(groupOf(topology, received({ source: 'kuma' }), 'argo', none)).toBeNull()
    expect(groupOf(topology, received({ source: 'checks' }), 'vps', none)).toBeNull()
  })

  test('a project naming its own known host joins that host; the infra table wins', () => {
    expect(groupOf(topology, received({ source: 'kuma' }), 'argo', { host: 'vps' })).toBe('host:vps')
    expect(groupOf(topology, received({ source: 'hyperdx' }), 'argo', { host: 'VPS' })).toBe('host:vps')
    expect(groupOf(topology, received({ source: 'kuma' }), 'argo', { host: 'nowhere' })).toBeNull()
    expect(groupOf(topology, received({ source: 'kuma' }), 'vps', { host: 'homelab' })).toBe('host:vps')
  })

  test("with no host of its own, the one host its targets name; the table's list only where they name none", () => {
    const of = (repo: string, targetHosts: string[], host: string | null = null) =>
      groupOf(topology, received({ source: 'kuma' }), repo, { host, targetHosts })
    expect(of('argo', ['vps'])).toBe('host:vps')
    expect(of('argo', ['vps'], 'homelab')).toBe('host:homelab')
    expect(of('argo', ['vps', 'homelab'])).toBeNull()
    expect(of('argo', ['nowhere'])).toBeNull()
    expect(of('listed', [])).toBe('host:vps')
    expect(of('listed', ['vps', 'homelab'])).toBeNull()
    expect(of('listed', ['mini'])).toBe('host:macmini')
  })

  test('mini names the Mac mini: alerts of two repos with host: mini join one incident; targets on two hosts join none', () => {
    const of = (repo: string, project: { host?: string | null; targetHosts?: string[] }) =>
      groupOf(topology, received({ source: 'kuma' }), repo, { host: null, targetHosts: [], ...project })
    expect(of('argo', { host: 'mini' })).toBe('host:macmini')
    expect(of('nexus', { host: 'mini' })).toBe('host:macmini')
    expect(of('argo', { targetHosts: ['mini'] })).toBe('host:macmini')
    expect(of('argo', { targetHosts: ['mini', 'vps'] })).toBeNull()
    const owned = { ...topology, hosts: new Set(['mini', 'vps']) }
    expect(groupOf(owned, received({ source: 'kuma' }), 'argo', { host: 'mini', targetHosts: [] })).toBe('host:mini')
  })

  test('origin is a word a person uses; an alert is an incident, a failing check on the default branch too', () => {
    expect(originOf('kuma')).toBe('infrastructure')
    expect(originOf('hyperdx')).toBe('application')
    expect(originOf('checks')).toBe('github')
    expect(originOf('feedback:argo')).toBe('feedback')
    expect(originOf('owner:hermes')).toBe('you')
    expect(issueKindOf(received({ source: 'kuma' }))).toBe('incident')
    expect(issueKindOf(received({ source: 'checks' }))).toBe('incident')
    expect(issueKindOf(received({ source: 'launchd' }))).toBe('bug')
    expect(issueKindOf({ signal: signal({ kind: 'request' }), alert: null })).toBe('feature')
  })

  test('a signal of agent trust never becomes an incident, whatever kind it claims', () => {
    expect(issueKindOf({ signal: signal({ kind: 'alert', trust: 'agent', source: 'agent:argo' }), alert: null })).toBe(
      'bug',
    )
    expect(issueKindOf({ signal: signal({ kind: 'alert', trust: 'agent', source: 'kuma' }), alert: null })).toBe('bug')
  })

  test('a fingerprint ignores case, digits and punctuation', () => {
    expect(fingerprintOf('o/r', 'Crash on page 12!')).toBe(fingerprintOf('o/r', 'crash on page 7'))
    expect(fingerprintOf('o/r', 'crash on page')).not.toBe(fingerprintOf('o/x', 'crash on page'))
  })

  test('a fingerprint keeps a release version: a bump to another version is another ask', () => {
    expect(fingerprintOf('o/r', 'Bump app to 3.39.0')).not.toBe(fingerprintOf('o/r', 'Bump app to 3.28.3'))
    expect(fingerprintOf('o/r', 'Bump app to 3.39.0')).toBe(fingerprintOf('o/r', 'bump app to v3.39.0!'))
  })

  test('versions are compared only where both sides name one', () => {
    expect(versionsOf('Bump basalt-ui 3.39.0 and v3.38.0-rc.1')).toEqual(['3.38.0-rc.1', '3.39.0'])
    expect(sameVersions('Bump app to 3.39.0', 'Bump app to 3.28.3')).toBe(false)
    expect(sameVersions('Bump app to 3.39.0', 'Bump app to v3.39.0')).toBe(true)
    expect(sameVersions('Bump app to 3.39.0', 'Login page crashes')).toBe(true)
    // a dotted date or an address is no release
    expect(versionsOf('Export fails 21.12.2026 on 192.0.2.1')).toEqual([])
  })
})

test('statesAcceptance reads the key on its own line or run on in one, as filed', () => {
  for (const text of [
    'acceptance: make check passes',
    'acceptance:\n- it passes',
    'why: a. change: b. acceptance: c. not: d.',
  ])
    expect(statesAcceptance(text)).toBe(true)
  for (const text of ['it fails the acceptance test', 'acceptance: none', 'acceptance:\ndecided: keep it'])
    expect(statesAcceptance(text)).toBe(false)
})
