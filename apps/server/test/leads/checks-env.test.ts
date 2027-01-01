import { describe, expect, test } from 'bun:test'
import { defaultProject } from '@software-factory/contract/project'
import { storedChecks } from '../../src/app/leads-checks.ts'
import type { StoredProject } from '../../src/domains/planning/sync.ts'

const stored = (
  name: string,
  source: 'file' | 'local' | 'defaults',
  patch: Record<string, unknown> = {},
): StoredProject =>
  ({
    name,
    repo: `/src/${name}`,
    source,
    project: { ...defaultProject(name), ...patch },
  }) as unknown as StoredProject

const checksOf = (projects: StoredProject[], workGhConfigDir: string | null) =>
  storedChecks(
    {
      run: async (fn: never) => (fn as (tx: unknown) => unknown)({ planning: { projects: async () => projects } }),
    } as never,
    {
      workGhConfigDir,
    },
  )

const envOf = async (checks: ReturnType<typeof checksOf>, repo: string) => {
  const env = await checks.env(repo)
  if (!env.ok) throw new Error('env failed')
  return env.value
}

describe("a lead's session env", () => {
  const projects = [
    stored('own', 'file', { env: { ORB_FORMAT: 'json' } }),
    stored('plain', 'defaults'),
    stored('team', 'local', { env: { ORB_FORMAT: 'json' } }),
    stored('flagged', 'file', { work: true }),
    stored('claimed', 'file', { work: true, env: { GH_CONFIG_DIR: '/own/gh' } }),
  ]

  test('a work repo (no project.yaml, or work: true) runs gh as the work account', async () => {
    const checks = checksOf(projects, '/cfg/gh-work')
    expect(await envOf(checks, '/src/plain')).toEqual({ GH_CONFIG_DIR: '/cfg/gh-work' })
    expect(await envOf(checks, '/src/flagged')).toEqual({ GH_CONFIG_DIR: '/cfg/gh-work' })
  })

  test('a host-local project is a work repo too, and keeps its own env', async () => {
    expect(await envOf(checksOf(projects, '/cfg/gh-work'), '/src/team')).toEqual({
      GH_CONFIG_DIR: '/cfg/gh-work',
      ORB_FORMAT: 'json',
    })
  })

  test("the project's own GH_CONFIG_DIR wins", async () => {
    expect(await envOf(checksOf(projects, '/cfg/gh-work'), '/src/claimed')).toEqual({ GH_CONFIG_DIR: '/own/gh' })
  })

  test("an own repo gets its project's env alone, and no host setting adds nothing", async () => {
    expect(await envOf(checksOf(projects, '/cfg/gh-work'), '/src/own')).toEqual({ ORB_FORMAT: 'json' })
    expect(await envOf(checksOf(projects, null), '/src/plain')).toEqual({})
  })
})

test('a cadence is told for an own project that states one, never for a work repo', async () => {
  const deploy = { ...defaultProject('x').deploy, mode: 'make', cadence: '2h' }
  const checks = checksOf(
    [stored('own', 'file', { deploy }), stored('team', 'local', { deploy }), stored('bare', 'file')],
    null,
  )
  const cadenceOf = async (repo: string) => {
    const read = await checks.cadence?.(repo)
    return read?.ok ? read.value : 'unread'
  }
  expect(await cadenceOf('/src/own')).toBe('2h')
  expect(await cadenceOf('/src/team')).toBeNull()
  expect(await cadenceOf('/src/bare')).toBeNull()
  expect(await cadenceOf('/src/unknown')).toBeNull()
})

describe("a lead's merge policy", () => {
  const projects = [
    stored('plain', 'file'),
    stored('stated', 'file', { merge: 'person', rules: ['docs/rules.md'] }),
    stored('rules-only', 'file', { rules: ['docs/rules.md'] }),
    stored('team', 'local'),
    stored('team-factory', 'local', { merge: 'factory' }),
    stored('defaults', 'defaults'),
  ]
  const policyOf = async (repo: string) => {
    const policy = await checksOf(projects, null).merge(repo)
    if (!policy.ok) throw new Error('merge failed')
    return policy.value
  }

  test('a project that states neither a merge nor rules, has no policy to name', async () => {
    expect(await policyOf('/src/plain')).toBeNull()
    expect(await policyOf('/src/defaults')).toBeNull()
    expect(await policyOf('/src/unknown')).toBeNull()
  })

  test('only what the file states is named: its merge and its rules, never a default', async () => {
    expect(await policyOf('/src/stated')).toEqual({ merger: 'person', rules: ['docs/rules.md'] })
    expect(await policyOf('/src/rules-only')).toEqual({ rules: ['docs/rules.md'] })
    expect(await policyOf('/src/team')).toBeNull()
    expect(await policyOf('/src/team-factory')).toEqual({ merger: 'factory', rules: [] })
  })
})
