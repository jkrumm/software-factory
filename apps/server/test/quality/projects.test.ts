import { expect, test } from 'bun:test'
import { projectFileProjects } from '../../src/app/quality-projects.ts'
import { parseProject } from '@software-factory/contract/project'
import type { BranchProjectFiles, FileRead, StoredProject } from '../../src/domains/planning/sync.ts'
import type { Projects } from '../../src/domains/quality/ports.ts'
import { ok } from '../../src/kernel/result.ts'

const MAKEFILE: Projects = {
  checksOf: async () => ok({ windowMs: 5, deployMode: 'make', makeVerify: true, probes: [] }),
}

function stored(source: StoredProject['source'], yaml: Record<string, unknown> = {}): StoredProject {
  const parsed = parseProject({ apiVersion: 'factory/v2', name: 'app', ...yaml }, 'app')
  if (!parsed.ok) throw new Error(parsed.message)
  return {
    name: 'app',
    repo: '/roots/app',
    source,
    project: parsed.project,
    projectSha: null,
    projectError: null,
    projectWarnings: [],
    plan: null,
    planSha: null,
    planError: null,
    planWarnings: [],
    branch: 'master',
    syncedAt: null,
  }
}

const NO_BRANCH_FILE: BranchProjectFiles = { projectOn: async () => ok({ state: 'absent' }) }

const projectsOf = (...rows: StoredProject[]) => projectsWith(NO_BRANCH_FILE, ...rows)

const projectsWith = (branchFiles: BranchProjectFiles, ...rows: StoredProject[]) =>
  projectFileProjects({
    branchFiles,
    uow: {
      run: async (work) => work({ planning: { projects: async () => rows } as never }),
      inTransaction: () => false,
    },
    fallback: MAKEFILE,
  })

test('deploy mode auto: the file’s mode and hold, and make verify from its target, never make version', async () => {
  const projects = projectsOf(
    stored('file', {
      deploy: { mode: 'auto', hold: '10m', targets: [{ name: 'prod', host: 'vps', verify: 'make verify' }] },
    }),
  )
  expect(await projects.checksOf('/roots/app')).toEqual({
    ok: true,
    value: { windowMs: 600_000, deployMode: 'auto', makeVerify: true, probes: [] },
  })
})

test('a batch rule gives the watch its longest wait; a work repo has none', async () => {
  const batch = { after: '30m', workflow: 'apple.yml', paths: ['apps/**'] }
  const ruled = await projectsOf(stored('file', { batch })).checksOf('/roots/app')
  expect(ruled.ok && ruled.value.batch).toEqual({ afterMs: 30 * 60_000, workflow: 'apple.yml', paths: ['apps/**'] })
  const work = await projectsOf(stored('file', { batch, work: true })).checksOf('/roots/app')
  expect(work.ok && work.value.batch).toBeUndefined()
  const local = await projectsOf(stored('local', { batch })).checksOf('/roots/app')
  expect(local.ok && local.value.batch).toBeUndefined()
})

test('a host-local project is read like a committed file: its mode and hold apply, not the Makefile’s', async () => {
  const projects = projectsOf(
    stored('local', {
      deploy: { mode: 'auto', hold: '10m', targets: [{ name: 'prod', host: 'vps', verify: 'make verify' }] },
    }),
  )
  expect(await projects.checksOf('/roots/app')).toEqual({
    ok: true,
    value: { windowMs: 600_000, deployMode: 'auto', makeVerify: true, probes: [] },
  })
})

test('a worktree below the repo is the repo; a URL target and the file’s probes are probes', async () => {
  const projects = projectsOf(
    stored('file', {
      deploy: {
        mode: 'none',
        hold: '30s',
        targets: [{ name: 'web', host: 'vps', verify: 'https://app.example.com/health' }],
        probes: [{ name: 'api', http: 'https://api.example.com/health', expect: 204 }],
      },
    }),
  )
  expect(await projects.checksOf('/roots/app/.claude/worktrees/x')).toEqual({
    ok: true,
    value: {
      windowMs: 30_000,
      deployMode: 'none',
      makeVerify: false,
      probes: [
        { name: 'web', http: 'https://app.example.com/health', expect: 200 },
        { name: 'api', http: 'https://api.example.com/health', expect: 204 },
      ],
    },
  })
})

test('mode make stays make: a missing version target is the proof’s red, not hidden here', async () => {
  const projects = projectsOf(stored('file', { deploy: { mode: 'make', hold: '1m' } }))
  expect(await projects.checksOf('/roots/app')).toMatchObject({
    ok: true,
    value: { deployMode: 'make', windowMs: 60_000, makeVerify: true },
  })
})

test('a file that names no target leaves verify to the Makefile', async () => {
  const projects = projectsOf(stored('file'))
  expect(await projects.checksOf('/roots/app')).toEqual({
    ok: true,
    value: { windowMs: 0, deployMode: 'none', makeVerify: true, probes: [] },
  })
})

test('no project.yaml, or no project at all: the Makefile, as before', async () => {
  const expected = ok({ windowMs: 5, deployMode: 'make' as const, makeVerify: true, probes: [] })
  expect(await projectsOf(stored('defaults')).checksOf('/roots/app')).toEqual(expected)
  expect(await projectsOf().checksOf('/roots/app')).toEqual(expected)
})

test('a target that verifies by another make target is carried, not dropped', async () => {
  const projects = projectsOf(
    stored('file', {
      deploy: {
        mode: 'auto',
        targets: [
          { name: 'a', host: 'mini', verify: 'make verify-apple' },
          { name: 'b', host: 'mini', verify: 'make verify-apple' },
        ],
      },
    }),
  )
  expect(await projects.checksOf('/roots/app')).toMatchObject({
    ok: true,
    value: { makeVerify: false, makeTargets: ['verify-apple'] },
  })
})

test('a project that ships by pull request is checked for CI; one that ships by push is not', async () => {
  const pr = projectsOf(stored('file', { ship: [{ paths: ['**'], via: 'pr' }] }))
  expect(await pr.checksOf('/roots/app')).toMatchObject({ ok: true, value: { ci: true } })
  const push = await projectsOf(stored('file', { ship: [{ paths: ['**'], via: 'push' }] })).checksOf('/roots/app')
  expect(push).toMatchObject({ ok: true })
  expect(push.ok && 'ci' in push.value).toBe(false)
})

const onBranch = (read: FileRead, seen: string[] = []): BranchProjectFiles => ({
  projectOn: async (repo, branch) => {
    seen.push(`${repo.path} ${branch}`)
    return ok(read)
  },
})
const TWO_TARGETS = {
  deploy: {
    mode: 'auto',
    targets: [
      { name: 'prod', host: 'vps', verify: 'make verify' },
      { name: 'next', host: 'vps', verify: 'make verify-next' },
    ],
  },
}

test('a ship on another base runs that branch’s targets, never one only the default branch names', async () => {
  const seen: string[] = []
  const value = {
    apiVersion: 'factory/v2',
    name: 'app',
    deploy: { mode: 'auto', hold: '2m', targets: [{ name: 'prod', host: 'vps', verify: 'make verify' }] },
  }
  const projects = projectsWith(onBranch({ state: 'text', sha: 's', value }, seen), stored('file', TWO_TARGETS))
  expect(await projects.checksOf('/roots/app', 'v1')).toEqual({
    ok: true,
    value: { windowMs: 120_000, deployMode: 'auto', makeVerify: true, probes: [] },
  })
  expect(seen).toEqual(['/roots/app v1'])
  expect(await projects.checksOf('/roots/app')).toMatchObject({ ok: true, value: { makeTargets: ['verify-next'] } })
  expect(seen).toHaveLength(1)
})

test('a base with no project file that parses is read like the default branch', async () => {
  const reads: FileRead[] = [
    { state: 'absent' },
    { state: 'unreadable', sha: null, message: 'bad' },
    { state: 'text', sha: 's', value: { nonsense: true } },
  ]
  for (const read of reads) {
    const projects = projectsWith(onBranch(read), stored('file', TWO_TARGETS))
    expect(await projects.checksOf('/roots/app', 'v1')).toMatchObject({
      ok: true,
      value: { makeTargets: ['verify-next'] },
    })
  }
})
