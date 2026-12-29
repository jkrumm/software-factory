import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { parseYamlText } from '../../src/adapters/planning/git-projects.ts'
import { defaultProject, parseProject, ProjectFile, StoredProjectFile } from '@software-factory/contract/project'
import { signalsView, watchOwnsRed } from '../../src/domains/planning/signals.ts'
import { projectName, projectOf, type StoredProject, synced } from '../../src/domains/planning/sync.ts'

const ROOT = join(import.meta.dir, '..', '..', '..', '..')

const yaml = (text: string): unknown => {
  const parsed = parseYamlText(text)
  if (!parsed.ok) throw new Error(parsed.message)
  return parsed.value
}

describe('project.yaml', () => {
  test("the factory's own file (apiVersion factory/v2) parses, with its defaults filled in", async () => {
    const parsed = parseProject(yaml(await Bun.file(join(ROOT, 'project.yaml')).text()), 'software-factory')
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.project.leads).toBe(64)
    expect(parsed.project.ship).toEqual([{ via: 'pr' }])
    expect(parsed.project.signals.github?.author).toBe('jkrumm')
    expect(parsed.project.deploy.targets[0]?.verify).toBe('make verify')
    expect(parsed.project.checks).toMatchObject({ fast: 'make check-fast', full: 'make check', ci: true })
    // the gate's entries are held to CI's matrix (apps/cli/test/off-mini-gate.test.ts)
    expect(parsed.project.checks?.offMini).toBeDefined()
  })

  test('deploy.paths: empty by default, globs accepted, an empty or non-string entry refused', () => {
    const parse = (paths: string) =>
      parseProject(yaml(`apiVersion: factory/v2\nname: lab\ndeploy: { paths: ${paths} }`), 'lab')
    expect(defaultProject('lab').deploy.paths).toEqual([])
    const set = parse("['apps/**', Makefile]")
    expect(set.ok && set.project.deploy.paths).toEqual(['apps/**', 'Makefile'])
    for (const bad of ["['']", '[1]', 'apps']) expect(parse(bad).ok).toBe(false)
  })

  test('checks: none by default (one make check), tiers fill full and ci, anything but a make target is refused', () => {
    const parse = (checks: string) => parseProject(yaml(`apiVersion: factory/v2\nname: lab\nchecks: ${checks}`), 'lab')
    expect(defaultProject('lab').checks).toBeNull()
    const tiers = parse('{ fast: make check-fast }')
    expect(tiers.ok && tiers.project.checks).toEqual({ fast: 'make check-fast', full: 'make check', ci: false })
    const sharded = parse('{ fast: make check-fast, full: make ci-full, ci: true }')
    expect(sharded.ok && sharded.project.checks).toEqual({ fast: 'make check-fast', full: 'make ci-full', ci: true })
    for (const bad of [
      '{ full: make check }',
      '{ fast: bun test }',
      '{ fast: "make a; rm -rf /" }',
      '{ fast: make a, x: 1 }',
    ])
      expect(parse(bad).ok).toBe(false)
    // a stored project reads back through the same schema, and an old stored row has no checks at all
    const stored = StoredProjectFile.parse(sharded.ok ? sharded.project : null)
    expect(stored.checks?.ci).toBe(true)
    expect(ProjectFile.parse({ apiVersion: 'factory/v2', name: 'lab' }).checks).toBeNull()
  })

  test('lanes cap the leads of a resource: none by default, a lane name and a cap of 1 to 64', () => {
    const parse = (lanes: string) => parseProject(yaml(`apiVersion: factory/v2\nname: lab\nlanes: ${lanes}`), 'lab')
    expect(defaultProject('lab').lanes).toEqual({})
    const ok = parse('{ apple: 1, web-ui: 3 }')
    expect(ok.ok && ok.project.lanes).toEqual({ apple: { leads: 1 }, 'web-ui': { leads: 3 } })
    // `memory` is retired: a file written before still parses, whatever it says, and nothing of it is kept
    const heavy = parse('{ apple: { leads: 1, memory: 18GiB }, web: { leads: 2 } }')
    expect(heavy.ok && heavy.project.lanes).toEqual({ apple: { leads: 1 }, web: { leads: 2 } })
    expect(parse('{ apple: { leads: 1, ram: 4GiB } }').ok).toBe(false)
    // a row stored while a lane reserved memory still reads
    const stored = { ...defaultProject('lab'), lanes: { apple: { leads: 1, memoryMib: 18_432 } } }
    expect(StoredProjectFile.parse(stored).lanes).toEqual({ apple: { leads: 1 } })
    expect(parse('{ apple: 0 }').ok).toBe(false)
    expect(parse('{ apple: 65 }').ok).toBe(true)
    expect(parse('{ apple: 1.5 }').ok).toBe(false)
    expect(parse('{ Apple: 1 }').ok).toBe(false)
  })

  test('hygiene.check defaults on; false needs a reason, and an unknown key is an error', () => {
    const parse = (hygiene: string) =>
      parseProject(yaml(`apiVersion: factory/v2\nname: lab\nhygiene: ${hygiene}`), 'lab')
    expect(defaultProject('lab').hygiene).toEqual({
      check: true,
      pages: [],
      holds: [],
      waive: [],
      skip: [],
      only: [],
      probes: [],
    })
    const off = parse('{ check: false, reason: needs the owner library }')
    expect(off.ok && off.project.hygiene).toEqual({
      check: false,
      reason: 'needs the owner library',
      pages: [],
      holds: [],
      waive: [],
      skip: [],
      only: [],
      probes: [],
    })
    const bare = parse('{ check: false }')
    expect(bare.ok).toBe(false)
    expect(!bare.ok && bare.message).toContain('hygiene.reason')
    expect(parse('{ chek: false }').ok).toBe(false)
  })

  test('hygiene.skip names a built-in probe with a reason, once; check and the declared probe are not skippable', () => {
    const parse = (skip: string) =>
      parseProject(yaml(`apiVersion: factory/v2\nname: lab\nhygiene: { skip: ${skip} }`), 'lab')
    const ok = parse('[{ probe: browser, reason: keeps the devtools server }]')
    expect(ok.ok && ok.project.hygiene.skip).toEqual([{ probe: 'browser', reason: 'keeps the devtools server' }])
    for (const bad of [
      '[{ probe: browser }]',
      '[{ probe: browser, reason: "" }]',
      '[{ probe: check, reason: x }]',
      '[{ probe: probe, reason: x }]',
      '[{ probe: nope, reason: x }]',
      '[{ probe: browser, reason: a }, { probe: browser, reason: b }]',
    ]) {
      expect(parse(bad).ok).toBe(false)
    }
  })

  test('hygiene.only names the opt-in probes a project is swept for, once; a probe that runs the repo is not one', () => {
    const parse = (only: string) =>
      parseProject(yaml(`apiVersion: factory/v2\nname: lab\nwork: true\nhygiene: { only: ${only} }`), 'lab')
    const ok = parse('[dependabot]')
    expect(ok.ok && ok.project.hygiene.only).toEqual(['dependabot'])
    for (const bad of [
      '[dependabot, dependabot]',
      '[check]',
      '[probe]',
      '[judgment]',
      '[links]',
      '[nope]',
      'dependabot',
    ]) {
      expect(parse(bad).ok).toBe(false)
    }
  })

  test('hygiene.holds is a name, a quoted version line and a reason; npm unless it says', () => {
    const hold = (entry: string) =>
      parseProject(yaml(`apiVersion: factory/v2\nname: lab\nhygiene: { holds: [${entry}] }`), 'lab')
    const ok = hold('{ name: postgres, version: "4", reason: the ORM does not support it }')
    expect(ok.ok && ok.project.hygiene.holds).toEqual([
      { name: 'postgres', version: '4', reason: 'the ORM does not support it', ecosystem: 'npm' },
    ])
    expect(hold('{ name: postgres, version: "4" }').ok).toBe(false)
    expect(hold('{ name: postgres, version: 4, reason: r }').ok).toBe(false)
    expect(hold('{ name: postgres, version: ">=4", reason: r }').ok).toBe(false)
  })

  test('hygiene.probes are {name, target} with a slug target, never a shell string', () => {
    const parse = (probes: string) =>
      parseProject(yaml(`apiVersion: factory/v2\nname: lab\nhygiene: { probes: ${probes} }`), 'lab')
    const ok = parse('[{ name: demo, target: demo-check }]')
    expect(ok.ok && ok.project.hygiene.probes).toEqual([{ name: 'demo', target: 'demo-check' }])
    for (const bad of [
      '[{ name: demo, target: "make x; rm -rf /" }]',
      '[{ name: demo, target: "../x" }]',
      '[{ name: demo, target: Demo }]',
      '[{ name: demo, target: "" }]',
      '[{ name: "a b", target: x }]',
      '[{ name: demo }]',
      '[{ name: demo, target: x, cmd: y }]',
      '[{ name: demo, target: a }, { name: demo, target: b }]',
    ]) {
      expect(parse(bad).ok).toBe(false)
    }
  })

  test('doctor is `make <target>` or absent, never a shell string', () => {
    const parse = (doctor: string) => parseProject(yaml(`apiVersion: factory/v2\nname: lab\ndoctor: ${doctor}`), 'lab')
    expect(defaultProject('lab').doctor).toBeNull()
    const ok = parse('make doctor')
    expect(ok.ok && ok.project.doctor).toBe('make doctor')
    for (const bad of ['"scripts/doctor.sh"', '"make doctor; rm -rf /"', '"make"', '""', '[make doctor]']) {
      expect(parse(bad).ok).toBe(false)
    }
  })

  test("host is a slug naming the host the project's alerts sit on", () => {
    const parse = (host: string) => parseProject(yaml(`apiVersion: factory/v2\nname: lab\nhost: ${host}`), 'lab')
    const ok = parse('macmini')
    expect(ok.ok && ok.project.host).toBe('macmini')
    expect(parse('Not A Slug').ok).toBe(false)
    expect(defaultProject('lab').host).toBeUndefined()
  })

  test('leads, slots.run and signals are read; retired keys (jobs, ticktick, migrations, ship paths) are accepted and dropped', () => {
    const parsed = parseProject(
      yaml(
        [
          'apiVersion: factory/v2',
          'name: weatherorb',
          'leads: 2',
          'slots: { run: 45m }',
          'signals: { launchd: [com.example.weatherorb] }',
          'jobs: [deps]',
          'ticktick: { list: WeatherOrb }',
          'deploy: { migrations: [db/], targets: [{ name: mini, host: mini, verify: make verify }] }',
          "ship: [{ paths: ['**'], via: pr }]",
        ].join('\n'),
      ),
      'weatherorb',
    )
    expect(parsed).toMatchObject({
      ok: true,
      project: { leads: 2, slots: { run: '45m' }, signals: { launchd: ['com.example.weatherorb'] } },
    })
    if (!parsed.ok) return
    expect('jobs' in parsed.project || 'ticktick' in parsed.project).toBe(false)
    expect(parsed.project.deploy).not.toHaveProperty('migrations')
    expect(parsed.project.deploy.targets).toEqual([{ name: 'mini', host: 'mini', verify: 'make verify' }])
    expect(parsed.project.ship).toEqual([{ via: 'pr' }])
  })

  test('signals is strict: a typo or a retired source (kuma, hyperdx: the door routes now) is refused', () => {
    const parse = (signals: string) => parseProject(yaml(`apiVersion: factory/v2\nname: x\nsignals: ${signals}`), 'x')
    for (const bad of ['{ githb: { checks: true } }', '{ kuma: [web] }', '{ hyperdx: {} }']) {
      expect(parse(bad).ok).toBe(false)
    }
    expect(parse('{ github: { checks: true } }').ok).toBe(true)
  })

  test('a typo, a wrong version, a name that is not the directory and a bad value are refused with the reason', () => {
    const base = 'apiVersion: factory/v2\nname: x\n'
    expect(parseProject(yaml(`${base}lead: 2`), 'x')).toMatchObject({
      ok: false,
      message: expect.stringContaining('lead'),
    })
    expect(parseProject(yaml('apiVersion: factory/v1\nname: x'), 'x')).toMatchObject({ ok: false })
    expect(parseProject(yaml(`${base}leads: 0`), 'x')).toMatchObject({
      ok: false,
      message: expect.stringContaining('leads'),
    })
    expect(parseProject(yaml(base), 'other')).toEqual({
      ok: false,
      message: 'name is "x", the directory is "other"',
    })
    expect(parseProject(yaml(`${base}slots: { run: 10s }`), 'x')).toMatchObject({ ok: false })
  })

  test('duplicate keys and several documents are refused when the file is read; a merge key stays a plain key', () => {
    expect(parseYamlText('a: 1\na: 2\n')).toMatchObject({ ok: false })
    expect(parseYamlText('base: &b {x: 1}\nm:\n  <<: *b\n')).toMatchObject({
      ok: true,
      value: { m: { '<<': { x: 1 } } },
    })
    expect(parseYamlText('a: 1\n---\nb: 2\n')).toMatchObject({ ok: false })
  })
})

describe('sync', () => {
  const read = (project: unknown, plan: unknown = { state: 'absent' }, local?: unknown) => ({
    branch: 'origin/main',
    project: project as never,
    ...(local === undefined ? {} : { hostFile: local as never }),
    plan: plan as never,
  })
  const at = new Date('2026-11-07T10:00:00Z')
  const sync = (previous: StoredProject | null, input: ReturnType<typeof read>) =>
    synced({ previous, name: 'x', directory: 'x', repo: '/src/x', read: input, now: at })

  test('no project.yaml: the defaults, no cap on leads, no deploy', () => {
    const stored = sync(null, read({ state: 'absent' }))
    expect(stored).toMatchObject({ source: 'defaults', projectError: null, plan: null, branch: 'origin/main' })
    expect(stored.project).toEqual(defaultProject('x'))
    expect(stored.project.leads).toBe(64)
  })

  test('a plan row that waits on its own project prefix is refused: the plan is held broken', () => {
    const project = {
      state: 'text',
      sha: 'p1',
      value: { apiVersion: 'factory/v2', name: 'x', ship: [{ via: 'pr' }], checks: { fast: 'make check-fast' } },
    }
    const plan = {
      state: 'text',
      sha: 'l1',
      value: { version: 1, rows: [{ key: 'a', title: 'a', facts: { why: 'a' }, after: ['x:a'] }] },
    }
    expect(sync(null, read(project, plan)).planError).toMatchObject({ message: 'row a waits for itself', sha: 'l1' })
  })

  describe('a host-local project file', () => {
    const text = (sha: string, extra = '') => ({
      state: 'text',
      sha,
      value: {
        apiVersion: 'factory/v2',
        name: 'x',
        ship: [{ via: 'pr' }],
        checks: { fast: 'make check-fast' },
        ...(extra ? { leads: 2 } : {}),
      },
    })
    const absent = { state: 'absent' }

    test('stands in for a repo with no committed file: source local, its keys in force', () => {
      const stored = sync(null, read(absent, absent, text('l1')))
      expect(stored).toMatchObject({ source: 'local', projectSha: 'l1', projectError: null, projectWarnings: [] })
      expect(stored.project.ship).toEqual([{ via: 'pr' }])
      expect(stored.project.checks).toEqual({ fast: 'make check-fast', full: 'make check', ci: false })
    })

    test('members stand in a local file, each policy filled in; a committed file with them is refused', () => {
      const value = { apiVersion: 'factory/v2', name: 'x', members: [{ path: 'repos/a', dependabot: 'factory' }] }
      const local = sync(null, read(absent, absent, { state: 'text', sha: 'l1', value }))
      expect(local.project.members).toEqual([{ path: 'repos/a', merge: 'person', dependabot: 'factory' }])
      const committed = sync(null, read({ state: 'text', sha: 'c1', value }, absent, absent))
      expect(committed.project.members).toBeUndefined()
      expect(committed.projectError?.message).toContain('members is a key of a host-local project file only')
    })

    test('the committed file wins and the project says the local one is ignored', () => {
      const committed = { state: 'text', sha: 'c1', value: { apiVersion: 'factory/v2', name: 'x', leads: 5 } }
      const stored = sync(null, read(committed, absent, text('l1')))
      expect(stored).toMatchObject({ source: 'file', projectSha: 'c1' })
      expect(stored.project.leads).toBe(5)
      expect(stored.project.ship).toEqual([{ via: 'push' }])
      expect(stored.projectWarnings).toEqual([expect.stringContaining('host-local project file')])
    })

    test('an edit is picked up, a deleted file puts the repo back on the defaults, a broken one keeps the last valid and says where', () => {
      const first = sync(null, read(absent, absent, text('l1')))
      const edited = sync(first, read(absent, absent, text('l2', 'leads')))
      expect(edited).toMatchObject({ source: 'local', projectSha: 'l2' })
      expect(edited.project.leads).toBe(2)
      const broken = sync(
        edited,
        read(absent, absent, { state: 'text', sha: 'l3', value: { apiVersion: 'factory/v2', name: 'x', leads: 0 } }),
      )
      expect(broken.project.leads).toBe(2)
      expect(broken.projectError).toMatchObject({
        sha: 'l3',
        message: expect.stringContaining('host-local project file'),
      })
      const unreadable = sync(
        edited,
        read(absent, absent, { state: 'unreadable', sha: null, message: 'x.yaml is not a regular file' }),
      )
      expect(unreadable.projectError?.message).toBe('host-local project file: x.yaml is not a regular file')
      expect(sync(edited, read(absent, absent, absent))).toMatchObject({ source: 'defaults', projectSha: null })
    })

    test('a local file is a work project: the committed file alone opens a repo to the read token', () => {
      const local = { ...sync(null, read(absent, absent, text('l1'))), source: 'local' as const }
      expect(signalsView(local).work).toBe(true)
    })
  })

  test('a project that states no leads gets 64 (no cap beyond the host); the bound is 64 for the repo and for a lane', () => {
    const base = 'apiVersion: factory/v2\nname: x\n'
    expect(parseProject(yaml(base), 'x')).toMatchObject({ ok: true, project: { leads: 64 }, warnings: [] })
    expect(parseProject(yaml(`${base}leads: 64\nlanes: { apple: 64, sim: { leads: 64 } }`), 'x')).toMatchObject({
      ok: true,
      project: { leads: 64, lanes: { apple: { leads: 64 }, sim: { leads: 64 } } },
      warnings: [],
    })
  })

  test('a leads above the bound is clamped and named, never a refused file; other bad values still refuse it', () => {
    const base = 'apiVersion: factory/v2\nname: x\n'
    const parsed = parseProject(
      yaml(`${base}leads: 100\nlanes: { apple: 70, sim: { leads: 65, memory: 2GiB }, web: 2 }`),
      'x',
    )
    expect(parsed).toMatchObject({
      ok: true,
      project: { leads: 64, lanes: { apple: { leads: 64 }, sim: { leads: 64 }, web: { leads: 2 } } },
    })
    expect(parsed.ok && parsed.warnings).toEqual([
      'leads is 100, above the most a repo or lane takes: clamped to 64',
      'lanes.apple is 70, above the most a repo or lane takes: clamped to 64',
      'lanes.sim.leads is 65, above the most a repo or lane takes: clamped to 64',
    ])
    expect(parseProject(yaml(`${base}leads: 100.5`), 'x')).toMatchObject({ ok: false })
    expect(parseProject(yaml(`${base}leads: many`), 'x')).toMatchObject({ ok: false })
    const stored = sync(
      null,
      read({ state: 'text', sha: 'a', value: { apiVersion: 'factory/v2', name: 'x', leads: 12000 } }),
    )
    expect(stored).toMatchObject({ projectError: null, projectSha: 'a', project: { leads: 64 } })
    expect(stored.projectWarnings).toEqual(['leads is 12000, above the most a repo or lane takes: clamped to 64'])
    // a later file with nothing to clamp clears the warning
    const fixed = sync(
      stored,
      read({ state: 'text', sha: 'b', value: { apiVersion: 'factory/v2', name: 'x', leads: 12 } }),
    )
    expect(fixed.projectWarnings).toEqual([])
  })

  test('a file that stops parsing keeps the last valid content and records the error once per content', () => {
    const good = sync(null, read({ state: 'text', sha: 'a', value: { apiVersion: 'factory/v2', name: 'x', leads: 3 } }))
    expect(good).toMatchObject({ source: 'file', projectSha: 'a' })
    expect(good.project.leads).toBe(3)
    const broken = sync(
      good,
      read({ state: 'text', sha: 'b', value: { apiVersion: 'factory/v2', name: 'x', leads: 0 } }),
    )
    expect(broken.project.leads).toBe(3)
    expect(broken.projectError).toMatchObject({ sha: 'b', message: expect.stringContaining('leads') })
    const fixed = sync(
      broken,
      read({ state: 'text', sha: 'c', value: { apiVersion: 'factory/v2', name: 'x', leads: 4 } }),
    )
    expect(fixed).toMatchObject({ projectError: null, projectSha: 'c' })
  })

  test('a plan that stops parsing keeps the last valid plan; a deleted plan is no plan', () => {
    const plan = { version: 1, rows: [{ key: 'a', title: 'A', facts: { why: 'y' } }] }
    const withPlan = sync(null, read({ state: 'absent' }, { state: 'text', sha: 'p1', value: plan }))
    expect(withPlan.plan?.rows).toHaveLength(1)
    const broken = sync(withPlan, read({ state: 'absent' }, { state: 'text', sha: 'p2', value: { version: 2 } }))
    expect(broken.plan?.rows).toHaveLength(1)
    expect(broken.planError?.sha).toBe('p2')
    const gone = sync(broken, read({ state: 'absent' }))
    expect(gone).toMatchObject({ plan: null, planError: null })
  })

  test('a second directory of a name keeps its own key; a stored repo keeps its name', () => {
    const taken = new Map([['app', '/a/app']])
    expect(projectName('app', '/a/app', taken)).toBe('app')
    expect(projectName('app', '/b/app', taken)).toMatch(/^app~[0-9a-f]{8}$/)
  })

  test('an Issue repo is a project by name, by path, or by a worktree below the path (the longest wins)', () => {
    const p = (name: string, repo: string) => ({ name, repo }) as StoredProject
    const projects = [p('a', '/src/a'), p('ab', '/src/a/b')]
    expect(projectOf(projects, 'a')?.name).toBe('a')
    expect(projectOf(projects, '/src/a')?.name).toBe('a')
    expect(projectOf(projects, '/src/a/.claude/worktrees/x')?.name).toBe('a')
    expect(projectOf(projects, '/src/a/b/c')?.name).toBe('ab')
    expect(projectOf(projects, '/src/other')).toBeUndefined()
  })
})

describe('what intake hears', () => {
  const stored = (raw: unknown, source: 'file' | 'local' | 'defaults' = 'file'): StoredProject => {
    const parsed = parseProject(raw, 'x')
    if (!parsed.ok) throw new Error(parsed.message)
    return { name: 'x', repo: '/src/x', source, project: parsed.project } as StoredProject
  }

  test('work: true keeps a repo with a project.yaml a work repo', () => {
    const view = signalsView(stored({ apiVersion: 'factory/v2', name: 'x', work: true }))
    expect(view.work).toBe(true)
    expect(signalsView(stored({ apiVersion: 'factory/v2', name: 'x' })).work).toBe(false)
  })

  test('the default branch is watched without a signals.github block; a work project and checks: false are not', () => {
    const sources = (extra: Record<string, unknown>, source: 'file' | 'local' | 'defaults' = 'file') =>
      signalsView(stored({ apiVersion: 'factory/v2', name: 'x', ...extra }, source)).sources
    expect(sources({})).toEqual(['checks'])
    expect(sources({ signals: { github: {} } })).toEqual(['github', 'checks'])
    expect(sources({ signals: { github: { checks: false } } })).toEqual(['github'])
    expect(sources({ work: true })).toEqual([])
    expect(sources({}, 'local')).toEqual([])
    expect(sources({}, 'defaults')).toEqual([])
  })

  test('the watch stands for the weekly check probe only where CI runs the full gate or the file asks for it', () => {
    const owns = (extra: Record<string, unknown>) =>
      watchOwnsRed(stored({ apiVersion: 'factory/v2', name: 'x', ...extra }))
    const ci = { checks: { fast: 'make check-fast', ci: true } }
    expect(owns({})).toBe(false)
    expect(owns(ci)).toBe(true)
    expect(owns({ signals: { github: { checks: true } } })).toBe(true)
    expect(owns({ ...ci, signals: { github: { checks: false } } })).toBe(false)
    expect(owns({ ...ci, work: true })).toBe(false)
  })

  test('the automatic sources a project lists, its heal rules in milliseconds, and a repo without a file is a work repo', () => {
    const view = signalsView(
      stored({
        apiVersion: 'factory/v2',
        name: 'x',
        host: 'macmini',
        signals: { github: { label: 'factory', checks: true, author: 'me', since: '2026-11-07' }, launchd: ['com.x'] },
        heal: [{ when: 'kuma.down', grace: '5m', runbook: 'make restart', max: 2 }],
      }),
    )
    expect(view).toEqual({
      repo: 'x',
      checkout: stored({ apiVersion: 'factory/v2', name: 'x' }).repo,
      work: false,
      hygieneOnly: false,
      name: 'x',
      host: 'macmini',
      targetHosts: [],
      sources: ['github', 'checks', 'launchd'],
      github: { label: 'factory', author: 'me', since: '2026-11-07' },
      launchd: ['com.x'],
      heal: [{ when: 'kuma.down', graceMs: 300_000, runbook: 'make restart', max: 2 }],
    })
    const targets = ['prod', 'next'].map((name) => ({ name, host: 'vps', verify: 'make verify' }))
    expect(signalsView(stored({ apiVersion: 'factory/v2', name: 'x', deploy: { targets } })).targetHosts).toEqual([
      'vps',
    ])
    const work = signalsView(stored({ apiVersion: 'factory/v2', name: 'x' }, 'defaults'))
    expect(work).toMatchObject({ work: true, host: null, sources: [], github: null, launchd: [], heal: [] })
    // the owner's file names probes under hygiene.only: the intake takes the hygiene loop's finding of a work repo (NL78)
    const opted = signalsView(
      stored({ apiVersion: 'factory/v2', name: 'x', work: true, hygiene: { only: ['dependabot'] } }, 'local'),
    )
    expect(opted).toMatchObject({ work: true, hygieneOnly: true, sources: [], name: 'x' })
  })
})
