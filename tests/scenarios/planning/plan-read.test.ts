import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { ChainModel, PlanningPassAnswer, ProjectIndexModel, ProjectPlanModel } from '@software-factory/contract'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { factory } from '../harness.ts'
import { type Lab, startLab } from './lab.ts'

let lab: Lab

const PLAN = `version: 1
rows:
  - key: tokens
    title: The design tokens
    facts: { what: the colour and spacing tokens, why: every screen reads them }
  - key: screens
    title: The screens
    facts: { what: the three screens, why: they use the tokens }
    after: [tokens]
  - key: private-work
    title: A step in a work repo
    facts: { what: the work repo's build }
    repo: bare
  - key: adopted
    issue: 1
  - key: later
    title: Not yet
    facts: { what: a step with a date }
    not_before: 2099-01-01T10:00:00+02:00
  - key: cross
    title: Waits for a work repo
    facts: { what: a step behind the work repo }
    after: [bare:step, ghost:step]
`

beforeAll(async () => {
  lab = await startLab({
    leads: true,
    repos: {
      app: { project: 'apiVersion: factory/v2\nname: app\n', plan: PLAN },
      bare: { project: 'apiVersion: factory/v2\nname: bare\nwork: true\n' },
    },
  })
  expect((await lab.cli(['project', 'sync'])).code).toBe(0)
  expect((await lab.cli(['plan', 'pass'])).code).toBe(0)
})

afterAll(async () => {
  await lab.stop()
})

const plan = (name: string, as: 'owner' | 'agent' | 'read') =>
  factory(lab.world, ['plan', 'show', name], { FACTORY_URL: lab.server.url }, { as })

test('a lead reads the rows of a project with their state, their words and their after keys', async () => {
  const result = await plan('app', 'agent')
  expect(result.code).toBe(0)
  const model = ProjectPlanModel.parse(JSON.parse(result.out))
  expect(model.project).toBe('app')
  expect(model.rows.map((r) => [r.key, r.state, r.title, r.after, r.what])).toEqual([
    ['tokens', 'open', 'The design tokens', [], 'the colour and spacing tokens'],
    ['screens', 'waiting', 'The screens', ['tokens'], 'the three screens'],
    ['private-work', 'open', 'A step in a work repo', [], "the work repo's build"],
    ['adopted', 'open', null, [], null],
    ['later', 'waiting', 'Not yet', [], 'a step with a date'],
    ['cross', 'waiting', 'Waits for a work repo', ['bare:step', 'ghost:step'], 'a step behind the work repo'],
  ])
  expect(model.rows.find((r) => r.key === 'screens')?.reason).toBe('after app:tokens')
})

test('the owner reads a work project and the target of a row filed into it; the read token gets neither', async () => {
  const owner = await plan('bare', 'owner')
  expect(owner.code).toBe(0)
  expect(ProjectPlanModel.parse(JSON.parse(owner.out)).rows).toEqual([])
  expect((await plan('bare', 'agent')).code).toBe(0)
  expect((await plan('bare', 'read')).code).toBe(4)

  const asOwner = ProjectPlanModel.parse(JSON.parse((await plan('app', 'owner')).out))
  expect(asOwner.rows.find((r) => r.key === 'private-work')?.target).toBe('bare')
  const asRead = ProjectPlanModel.parse(JSON.parse((await plan('app', 'read')).out))
  expect(asRead.rows.find((r) => r.key === 'private-work')?.target).toBe('private')
  expect(asRead.rows.find((r) => r.key === 'tokens')?.target).toBe('app')
  // nor does it learn the work project a row waits for, in the keys or in the reason
  const cross = asRead.rows.find((r) => r.key === 'cross')
  expect(cross?.after).toEqual(['private:step', 'private:step'])
  expect(cross?.reason).toBe('after private:step (no such row), private:step (no such row)')
  expect(asRead.rows.find((r) => r.key === 'later')?.reason).toBe('not before 2099-01-01T10:00:00+02:00')
  expect(JSON.stringify(asRead)).not.toContain('bare')
  expect(JSON.stringify(asRead)).not.toContain('ghost')
  expect(asOwner.rows.find((r) => r.key === 'cross')?.reason).toBe(
    'after bare:step (no such row), ghost:step (no such row)',
  )
})

test('an unknown project is exit 4 for every caller, and --format plain prints one line per row', async () => {
  expect((await plan('nothing', 'agent')).code).toBe(4)
  const plain = await factory(
    lab.world,
    ['plan', 'show', 'app', '--format', 'plain'],
    { FACTORY_URL: lab.server.url },
    { as: 'agent' },
  )
  expect(plain.out.split('\n').slice(0, 2)).toEqual([
    expect.stringMatching(/^tokens\topen\tissue_\d+\t-\tThe design tokens$/),
    'screens\twaiting\t-\tafter app:tokens\tThe screens',
  ])
})

const row = (key: string, extra = '') => `  - key: ${key}
    title: Row ${key}
    facts: { what: the part ${key} owns }
${extra}`

/** One plan for both layouts. A folder has no row order, so the keys are in alphabetical order. */
const sameRows = (adopted: string) => `version: 1
rows:
${row('a-tokens')}${row('b-screens', '    after: [a-tokens]\n')}  - key: c-adopted
    issue: ${adopted}
${row('d-later', '    not_before: 2099-01-01T10:00:00+02:00\n')}${row('e-behind', '    after: [c-adopted]\n')}${row(
  'f-shipped',
  '    after: [a-tokens]\n    after_needs: shipped\n',
)}${row('g-free')}`

describe('a split plan', () => {
  let split: Lab

  const show = async (name: string) => ProjectPlanModel.parse((await split.cli(['plan', 'show', name])).json)
  const pass = async () => PlanningPassAnswer.parse((await split.cli(['plan', 'pass'])).json)
  const projectYaml = (name: string) => `apiVersion: factory/v2\nname: ${name}\n`
  /** states, reasons and outcomes, with what two repos cannot share (their names and Issue numbers) taken out */
  const states = async (name: string) =>
    (await show(name)).rows.map(({ key, state, reason, outcome, issue, title, after, what, kind }) => ({
      key,
      state,
      reason: reason?.replaceAll(`${name}:`, '').replace(/issue_\d+/g, 'issue') ?? null,
      outcome,
      filed: issue !== null,
      title,
      // a done row of a folder is its Issue: it waits for nothing
      after,
      what,
      kind,
    }))

  beforeAll(async () => {
    split = await startLab({
      leads: true,
      repos: {
        old: { project: projectYaml('old') },
        new: { project: projectYaml('new') },
        mixed: { project: projectYaml('mixed') },
      },
    })
    const adopted = (await split.file('old', 'filed by hand')).replace('issue_', '')
    await split.commit('old', { 'docs/plan.yaml': sameRows(adopted) })
    await split.commit('new', { 'docs/plan.yaml': sameRows(adopted) })
    await split.commit('new', {
      'docs/plan/build/plan.md':
        '---\nproduct: new\ntitle: build\nname: Build\nabout: [new]\noutcome: It builds.\n---\n',
    })
    const done = await split.cli(['plan', 'split', join(split.root, 'new', 'docs', 'plan.yaml'), '--plan', 'build'])
    expect(done.code).toBe(0)
    await split.commit('new', {})
    const folderRow = (title: string) => `title: ${title}\nfacts: { what: ${title} }\n`
    const planMd = (title: string) => `---\nproduct: mixed\ntitle: ${title}\n---\n`
    await split.commit('mixed', {
      'docs/plan.yaml': `version: 1\nrows:\n${row('legacy-row')}`,
      'docs/plan/live/plan.md': planMd('live'),
      'docs/plan/live/good.yaml': folderRow('good'),
      'docs/plan/live/done/gone.yaml': 'issue: 1\n',
      'docs/plan/live/broken.yaml': 'title: [\n',
      'docs/plan/live/gated.yaml': `${folderRow('gated')}gates: [{ release: v2 }]\n`,
      'docs/plan/parked/plan.md': planMd('parked'),
      'docs/plan/parked/parked-row.yaml': folderRow('parked'),
      'docs/plan/over/plan.md': planMd('over'),
      'docs/plan/over/over-row.yaml': folderRow('over'),
    })
    expect((await split.cli(['project', 'sync'])).code).toBe(0)
    expect((await show('mixed')).rows.map((r) => r.key)).toContain('gone')
    await rm(join(split.root, 'mixed', 'docs', 'plan', 'live', 'done', 'gone.yaml'))
    await split.commit('mixed', {})
    expect((await split.cli(['project', 'sync'])).code).toBe(0)
    expect((await split.cli(['plan', 'shelve', 'mixed/parked', '--reason', 'later'])).code).toBe(0)
    expect((await split.cli(['plan', 'close', 'mixed/over', '--reason', 'done with it'])).code).toBe(0)
  })

  afterAll(async () => {
    await split.stop()
  })

  test('gives the states, reasons and filing order the legacy file gives', async () => {
    const before = await states('old')
    expect(await states('new')).toEqual(before)

    const first = await pass()
    const filedOf = (answer: typeof first, project: string) =>
      answer.filed.filter((f) => f.project === project).map((f) => f.row)
    expect(filedOf(first, 'old')).toEqual(['a-tokens', 'g-free'])
    expect(filedOf(first, 'new')).toEqual(filedOf(first, 'old'))
    expect(await states('new')).toEqual(await states('old'))

    for (const { project, row: key, issue } of first.filed)
      if (key === 'a-tokens' && project !== 'mixed')
        expect((await split.cli(['issue', 'cancel', issue, '--reason', 'stop'])).code).toBe(0)
    const second = await pass()
    expect(filedOf(second, 'new')).toEqual(filedOf(second, 'old'))
    expect(await states('new')).toEqual(await states('old'))

    const chain = ChainModel.parse((await split.cli(['read', 'chain'])).json)
    const rowNodes = (name: string) =>
      chain.nodes
        .filter((node) => node.kind === 'row' && node.repo === name)
        .map((node) => [node.id.replace(`row:${name}:`, ''), node.state, node.planned, node.title, node.notBefore])
    expect(rowNodes('new')).toEqual(rowNodes('old'))
    expect(rowNodes('new').map(([key]) => key)).toContain('d-later')

    const index = ProjectIndexModel.parse((await split.cli(['read', 'project-index'])).json)
    const planOf = (name: string) => index.projects.find((p) => p.name === name)?.plan
    expect(planOf('new')).toEqual(planOf('old'))
  })

  test('lists both layouts with their plan names, a broken row alone is not filed, and a gated row files held by its gate', async () => {
    const model = await show('mixed')
    expect(model.rows.map((r) => [r.key, r.plan, r.path, r.state])).toEqual([
      ['legacy-row', null, 'docs/plan.yaml', 'open'],
      ['broken', 'live', 'docs/plan/live/broken.yaml', 'waiting'],
      ['gated', 'live', 'docs/plan/live/gated.yaml', 'open'],
      ['good', 'live', 'docs/plan/live/good.yaml', 'open'],
      ['over-row', 'over', 'docs/plan/over/over-row.yaml', 'waiting'],
      ['parked-row', 'parked', 'docs/plan/parked/parked-row.yaml', 'waiting'],
    ])
    const of = (key: string) => model.rows.find((r) => r.key === key)
    expect(of('broken')?.error).toBeTruthy()
    expect(of('broken')?.reason).toStartWith('broken row file: ')
    // a gate a legacy row cannot say is filed from the row file, as the Issue's own gate
    expect(of('gated')?.error).toBeNull()
    const [gate] = await split.world.db
      .sql`SELECT kind, ref FROM factory.planning_gates WHERE issue_id = ${of('gated')?.issue ?? ''}`
    expect(gate).toMatchObject({ kind: 'release', ref: 'v2' })
    expect(of('good')?.error).toBeNull()
    // a shelved and a closed plan's rows are not filed
    expect(of('parked-row')?.reason).toBe('plan mixed/parked is shelved: its rows are not filed')
    expect(of('over-row')?.reason).toBe('plan mixed/over is closed: its rows are not filed')
    expect([of('parked-row')?.issue, of('over-row')?.issue]).toEqual([null, null])

    const plain = await split.cli(['plan', 'show', 'mixed', '--format', 'plain'])
    expect(plain.out).toContain('\tlive\tdocs/plan/live/good.yaml')

    const filed = await split.cli(['issue', 'show', of('good')?.issue ?? '', '--format', 'json'])
    expect(filed.out).toContain('mixed/live')
  })
})
