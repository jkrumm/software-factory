// heavy: apps/cli/test/landing.paths
import { beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { BIN, calls, dir, git, locks, masterOf, origin, state, useLandWorld, work } from './land-support.ts'

/** `factory plan put` against a push repo with a local bare remote (land-support.ts), landed by the real `factory land`. */
setDefaultTimeout(60_000)
useLandWorld()

const PLAN_MD =
  '---\nproduct: app\nname: Demo\nabout: [app]\noutcome: The demo runs.\ntitle: The demo runs.\n---\n\nWhy.\n'
const row = (title: string) =>
  `title: ${title}\nfacts:\n  why: because\n  what: a step\n  change: add it\n  acceptance: it runs\n`
const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
}

/** Commits files on origin's master from the other clone. */
async function onOrigin(files: Record<string, string>): Promise<void> {
  const other = join(dir, 'other')
  await git(other, 'pull', '--quiet', '--rebase', 'origin', 'master')
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(other, path)), { recursive: true })
    await writeFile(join(other, path), text)
  }
  await git(other, 'add', '.')
  await git(other, 'commit', '--quiet', '-m', 'chore: seed')
  await git(other, 'push', '--quiet', 'origin', 'master')
}

const onOriginNow = (path: string) => git(origin, 'show', `master:${path}`)

async function script(path: string, text: string): Promise<void> {
  await writeFile(path, `#!/bin/sh\n${text}`)
  await chmod(path, 0o755)
}

/** The `factory` on PATH: the real CLI for `land` and `plan check`, the server's answers from the state directory. */
beforeEach(async () => {
  await script(
    join(dir, 'bin', 'factory'),
    `echo "factory $*" >> "$LAND_STATE/calls"
case "$1 $2" in
  "land "*|"plan check") exec bun ${BIN} "$@" ;;
  "plan show") cat "$LAND_STATE/plan-show" ;;
  "project show") cat "$LAND_STATE/project-show-$3" 2>/dev/null || cat "$LAND_STATE/project-show" ;;
  "issue show") cat "$LAND_STATE/issue-show" ;;
  "plan list") cat "$LAND_STATE/plan-list" ;;
  "project sync") echo '{}' ;;
  "plan pass") if [ -f "$LAND_STATE/pass-refused" ]; then echo '{"error":{"kind":"auth","message":"forbidden"}}' >&2; exit 3; fi; echo '{}' ;;
  "read seats") cat "$LAND_STATE/seats" ;;
esac
`,
  )
  await writeFile(join(state, 'project-show'), JSON.stringify({ repo: work, branch: 'origin/master' }))
  await writeFile(join(state, 'plan-show'), JSON.stringify({ rows: [] }))
  await writeFile(join(state, 'plan-list'), JSON.stringify({ plans: [] }))
  await writeFile(
    join(state, 'seats'),
    JSON.stringify({ seats: { rows: [{ seat: 'lead', tier: null, effort: null, costPerIssue: 1.25 }] } }),
  )
  await onOrigin({
    'project.yaml': 'name: app\nship:\n  - { via: push }\n',
    Makefile: 'check:\n\t@echo ran >> "$(LAND_STATE)/checked"\n',
    'docs/plan/demo/plan.md': PLAN_MD,
  })
  await writeFile(join(dir, 'one.yaml'), row('One'))
})

function put(key: string, file = 'one.yaml', args: string[] = []) {
  return run(['app/demo', key, '--row', `@${join(dir, file)}`, ...args])
}

function run(args: string[], extra: Record<string, string> = {}) {
  const proc = Bun.spawn(['bun', BIN, 'plan', 'put', ...args], {
    cwd: work,
    env: {
      ...process.env,
      ...GIT_ENV,
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      LAND_STATE: state,
      FACTORY_DEPLOY_LOCK_DIR: locks,
      FACTORY_PROJECTS_DIR: join(dir, 'projects'),
      FACTORY_DEPLOY_LOCK_POLL_MS: '20',
      FACTORY_LAND_POLL_MS: '20',
      FACTORY_LAND_FETCH_PAUSE_MS: '1',
      FACTORY_URL: 'http://127.0.0.1:1',
      FACTORY_TOKEN: 'test-token',
      ...extra,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const done = async () => ({
    code: await proc.exited,
    out: await new Response(proc.stdout).text(),
    err: await new Response(proc.stderr).text(),
  })
  return { proc, done: done() }
}

/** No worktree of a put is left, and no branch of one. */
async function expectClean(): Promise<void> {
  expect((await git(work, 'worktree', 'list')).split('\n')).toHaveLength(1)
  expect(await git(work, 'branch', '--list', 'plan-put/*')).toBe('')
}

const checked = () => Bun.file(join(state, 'checked')).exists()

describe('factory plan put', () => {
  test('adds, changes and leaves a row, on a moved base, without a check of the repo or a touch of the checkout', async () => {
    const head = await git(work, 'rev-parse', 'HEAD')
    const added = await put('demo-one').done
    expect(added.err).toContain('plan folder files only')
    expect(added.code).toBe(0)
    expect(added.out).toContain('added: demo/demo-one')
    expect(added.out).toContain(`commit: ${await masterOf()}`)
    expect(await onOriginNow('docs/plan/demo/demo-one.yaml')).toBe(row('One').trim())
    expect(await git(origin, 'log', '--format=%s', '-1', 'master')).toBe('docs(plan): add demo/demo-one')
    expect(await calls()).toContain('factory project sync --fetch true')

    await onOrigin({ 'moved.txt': 'moved\n' })
    await writeFile(join(dir, 'one.yaml'), row('One, changed'))
    const changed = await put('demo-one').done
    expect(changed.out).toContain('changed: demo/demo-one')
    expect(await git(origin, 'log', '--format=%s', '-1', 'master')).toBe('docs(plan): change demo/demo-one')

    const before = await masterOf()
    const same = await put('demo-one').done
    expect(same.code).toBe(0)
    expect(same.out).toContain('unchanged: demo/demo-one')
    expect(await masterOf()).toBe(before)

    expect(await checked()).toBe(false)
    expect(await git(work, 'rev-parse', 'HEAD')).toBe(head)
    expect(await git(work, 'status', '--porcelain')).toBe('')
    await expectClean()
  })

  test('--dry-run and a broken row land nothing', async () => {
    const before = await masterOf()
    const dry = await put('demo-one', 'one.yaml', ['--dry-run']).done
    expect(dry.out).toContain('would be added: demo/demo-one')
    await writeFile(join(dir, 'bad.yaml'), 'title: One\nnonsense: true\n')
    const bad = await put('demo-one', 'bad.yaml').done
    expect(bad.code).toBe(2)
    expect(bad.err).toContain('docs/plan/demo/demo-one.yaml:')
    expect(await masterOf()).toBe(before)
    await expectClean()
  })

  test('a done key, a plan without plan.md, a started row and a merge: person repo are refused', async () => {
    await onOrigin({ 'docs/plan/demo/done/demo-old.yaml': 'title: Old\n' })
    await writeFile(join(state, 'plan-show'), JSON.stringify({ rows: [{ key: 'demo-run', issue: 'issue_9' }] }))
    await writeFile(
      join(state, 'issue-show'),
      JSON.stringify({
        lead: 'lead-9-1',
        sessions: [{ id: 'lead-9-1', terminal: { id: 'term-9' } }],
        insights: { attempts: 1 },
      }),
    )
    const before = await masterOf()
    const done = await put('demo-old').done
    expect([done.code, done.err]).toEqual([2, expect.stringContaining('demo-old is done')])
    const started = await put('demo-run').done
    expect([started.code, started.err]).toEqual([2, expect.stringContaining('factory issue note 9')])
    await writeFile(join(state, 'project-show'), JSON.stringify({ repo: work, branch: 'origin/master' }))
    await onOrigin({ 'project.yaml': 'name: app\nmerge: person\nship:\n  - { via: pr }\n' })
    const person = await put('demo-one').done
    expect([person.code, person.err]).toEqual([2, expect.stringContaining('leaves the merge to a person')])
    expect(await git(origin, 'diff', '--name-only', before, 'master')).toBe('project.yaml')
    await expectClean()
  })

  test('a row whose Issue has no opened session is changed by --row; one whose session opened is refused', async () => {
    await onOrigin({ 'docs/plan/demo/demo-run.yaml': row('Old') })
    await writeFile(join(state, 'plan-show'), JSON.stringify({ rows: [{ key: 'demo-run', issue: 'issue_9' }] }))
    await writeFile(
      join(state, 'issue-show'),
      JSON.stringify({ state: 'queued', lead: null, sessions: [], insights: { attempts: 1 } }),
    )
    const queued = await put('demo-run').done
    expect([queued.code, queued.out]).toEqual([0, expect.stringContaining('changed: demo/demo-run')])

    // a tried attempt whose start never opened: its terminal is not set, so the Issue has not run
    await writeFile(join(dir, 'two.yaml'), row('Two'))
    await writeFile(
      join(state, 'issue-show'),
      JSON.stringify({
        state: 'queued',
        lead: null,
        sessions: [{ id: 'lead-9-1', terminal: null }],
        insights: { attempts: 1 },
      }),
    )
    const tried = await put('demo-run', 'two.yaml').done
    expect([tried.code, tried.out]).toEqual([0, expect.stringContaining('changed: demo/demo-run')])

    await writeFile(join(dir, 'three.yaml'), row('Three'))
    await writeFile(
      join(state, 'issue-show'),
      JSON.stringify({
        state: 'working',
        lead: null,
        sessions: [{ id: 'lead-9-1', terminal: { id: 'term-9' } }],
        insights: { attempts: 1 },
      }),
    )
    const started = await put('demo-run', 'three.yaml').done
    expect([started.code, started.err]).toEqual([2, expect.stringContaining('factory issue note 9')])
    await expectClean()
  })

  test('a plan without plan.md is refused', async () => {
    const made = Bun.spawn(
      ['bun', BIN, 'plan', 'put', 'app/other', 'other-one', '--row', `@${join(dir, 'one.yaml')}`],
      {
        env: { ...process.env, ...GIT_ENV, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, LAND_STATE: state },
        stderr: 'pipe',
      },
    )
    expect(await new Response(made.stderr).text()).toContain('plan.md is not there')
    expect(await made.exited).toBe(2)
    await expectClean()
  })

  test('a remote that moves between fetch and push is landed again', async () => {
    const other = join(dir, 'other')
    await script(
      join(work, '.git', 'hooks', 'pre-push'),
      `[ -f "${state}/raced" ] && exit 0
touch "${state}/raced"
unset GIT_DIR GIT_WORK_TREE
cd ${other} && git pull -q --rebase origin master && echo x > raced.txt && git add raced.txt && git commit -qm raced && git push -q origin master
exit 0
`,
    )
    const added = await put('demo-one').done
    expect(added.err).toContain('land: push: origin/master moved: rebasing and pushing again')
    expect(added.code).toBe(0)
    expect(await onOriginNow('docs/plan/demo/demo-one.yaml')).toContain('title: One')
    expect(await onOriginNow('raced.txt')).toBe('x')
    await expectClean()
  })

  test('two at once land both rows', async () => {
    await writeFile(join(dir, 'two.yaml'), row('Two'))
    const both = await Promise.all([put('demo-one').done, put('demo-two', 'two.yaml').done])
    expect(both.map((each) => (each.code === 0 ? '' : each.err))).toEqual(['', ''])
    expect(await onOriginNow('docs/plan/demo/demo-one.yaml')).toContain('title: One')
    expect(await onOriginNow('docs/plan/demo/demo-two.yaml')).toContain('title: Two')
    await expectClean()
  })

  test('SIGTERM during the push leaves no worktree and no branch', async () => {
    await script(join(work, '.git', 'hooks', 'pre-push'), `touch "${state}/pushing"\nexec sleep 30\n`)
    const before = await masterOf()
    const run = put('demo-one')
    while (!(await Bun.file(join(state, 'pushing')).exists())) await Bun.sleep(20)
    run.proc.kill('SIGTERM')
    const stopped = await run.done
    expect(stopped.code).toBe(143)
    expect(await masterOf()).toBe(before)
    await expectClean()
  })
})

/** A draft folder of the given files, written fresh. */
async function draft(files: Record<string, string>): Promise<string> {
  const folder = await mkdtemp(join(dir, 'draft-'))
  for (const [name, text] of Object.entries(files)) await writeFile(join(folder, name), text)
  return folder
}

const rowFiles = (keys: readonly string[]) => Object.fromEntries(keys.map((key) => [`${key}.yaml`, row(key)]))
const folderPut = (folder: string, args: string[] = [], env: Record<string, string> = {}) =>
  run(['app/big', '--folder', folder, ...args], env).done
const CHAT = { FACTORY_THREAD: '12', FACTORY_MESSAGE: '7' }
const projectShow = (extra: object) =>
  writeFile(join(state, 'project-show'), JSON.stringify({ repo: work, branch: 'origin/master', ...extra }))

describe('factory plan put --folder', () => {
  const twelve = Array.from({ length: 12 }, (_, i) => `big-${String(i + 1).padStart(2, '0')}`)

  test('a new plan of twelve rows is one commit, told to the chat; the same folder again is unchanged', async () => {
    await projectShow({ work: false })
    const folder = await draft({ 'plan.md': PLAN_MD, ...rowFiles(twelve), 'notes.md': 'mine\n' })
    const before = await masterOf()
    const landed = await folderPut(folder, [], CHAT)
    expect([landed.code, landed.err.includes('plan put:')]).toEqual([0, false])
    expect(await git(origin, 'rev-list', '--count', `${before}..master`)).toBe('1')
    expect(await git(origin, 'log', '--format=%B', '-1', 'master')).toBe(
      'docs(plan): land app/big\n\nTalk: 12, message 7',
    )
    expect((await git(origin, 'ls-tree', '--name-only', 'master', 'docs/plan/big/')).split('\n')).toHaveLength(13)
    expect(landed.out).toContain('rows: 12 added')
    expect(landed.out).toContain('seats: lead 12')
    expect(landed.out).toContain('cost: about 15.00 dollars')
    expect(landed.out).toContain('stop: factory plan pause app/big')
    expect(await calls()).toContain('factory project sync --fetch true --landed app/big/big-01')
    expect(await calls()).toContain(
      `factory thread landed 12 --plan app/big --commit ${await masterOf()} --added 12 --changed 0 --dropped 0 --dollars 15 --message 7`,
    )

    const again = await folderPut(folder, [], CHAT)
    expect([again.code, again.out.trim()]).toEqual([0, 'unchanged: app/big'])
    expect(await git(origin, 'rev-list', '--count', `${before}..master`)).toBe('1')
    await expectClean()
  })

  test('one row changed and one dropped, the rest untouched; a done key is skipped; a started row is named', async () => {
    const seed = Object.fromEntries(['big-a', 'big-b', 'big-c'].map((k) => [`docs/plan/big/${k}.yaml`, row(k)]))
    await onOrigin({
      'docs/plan/big/plan.md': PLAN_MD,
      ...seed,
      'docs/plan/big/done/big-old.yaml': 'issue: 3\ntitle: Old\n',
    })
    await writeFile(
      join(state, 'plan-show'),
      JSON.stringify({ rows: [{ key: 'big-a', plan: 'big', issue: 'issue_9', state: 'open' }] }),
    )
    await writeFile(
      join(state, 'issue-show'),
      JSON.stringify({
        lead: 'lead-9-1',
        sessions: [{ id: 'lead-9-1', terminal: { id: 'term-9' } }],
        insights: { attempts: 1 },
      }),
    )
    const folder = await draft({
      'big-a.yaml': row('A, changed').replace('facts:', 'seat: { role: light }\nfacts:'),
      'big-old.yaml': row('Old'),
    })
    const before = await masterOf()
    const landed = await folderPut(folder, ['--drop', 'big-b'])
    if (landed.code !== 0) throw new Error(landed.err)
    expect(landed.out).toContain('1 changed (big-a), 1 dropped (big-b)')
    expect(landed.out).toContain('skipped, done: big-old')
    expect(landed.out).toContain(
      'big-a is Issue 9; its lead hears the new facts; the change of title and seat no longer applies',
    )
    expect((await git(origin, 'diff', '--name-status', before, 'master')).split('\n').sort()).toEqual([
      'D\tdocs/plan/big/big-b.yaml',
      'M\tdocs/plan/big/big-a.yaml',
    ])
    await expectClean()
  })

  test('a dropped row whose Issue is closed is not said to run on', async () => {
    await onOrigin({
      'docs/plan/big/plan.md': PLAN_MD,
      ...Object.fromEntries(['big-a', 'big-b'].map((k) => [`docs/plan/big/${k}.yaml`, row(k)])),
    })
    await writeFile(
      join(state, 'plan-show'),
      JSON.stringify({ rows: [{ key: 'big-b', plan: 'big', issue: 'issue_9', state: 'closed' }] }),
    )
    await writeFile(
      join(state, 'issue-show'),
      JSON.stringify({ state: 'closed', lead: 'lead-9-1', sessions: [{ id: 'lead-9-1' }], insights: { attempts: 1 } }),
    )
    const landed = await folderPut(await draft({ 'plan.md': PLAN_MD }), ['--drop', 'big-b'])
    if (landed.code !== 0) throw new Error(landed.err)
    expect(landed.out).toContain('dropped (big-b)')
    expect(landed.out).not.toContain('runs on')
    expect(landed.out).not.toContain('started')
    await expectClean()
  })

  test('a caller refused the planning pass is told that the server files the rows', async () => {
    await writeFile(join(state, 'pass-refused'), '')
    const landed = await folderPut(await draft({ 'plan.md': PLAN_MD, ...rowFiles(['big-a']) }))
    expect(landed.code).toBe(0)
    expect(landed.out).toContain("filed nothing: the server's own pass files the rows")
    expect(landed.err).not.toContain('forbidden')
  })

  test('a broken row, a closed plan and, for a chat, a work repo land nothing', async () => {
    const before = await masterOf()
    const broken = await folderPut(await draft({ 'plan.md': PLAN_MD, 'big-a.yaml': 'title: A\nnonsense: true\n' }))
    expect([broken.code, broken.err]).toEqual([2, expect.stringContaining('docs/plan/big/big-a.yaml:')])
    const folder = await draft({ 'plan.md': PLAN_MD, ...rowFiles(['big-a']) })
    for (const shown of [{ work: true }, {}]) {
      await projectShow(shown)
      const refused = await folderPut(folder, [], CHAT)
      expect([refused.code, refused.err]).toEqual([2, expect.stringContaining('work repo')])
    }
    await projectShow({ closedPlans: ['app/big'] })
    const closed = await folderPut(folder)
    expect([closed.code, closed.err]).toEqual([2, expect.stringContaining('land the work as a new plan')])
    expect(await masterOf()).toBe(before)
    await expectClean()
  })

  test('a chat lands nothing on a work repo, by one row or by a row that names one', async () => {
    const before = await masterOf()
    await projectShow({ work: false })
    await writeFile(join(state, 'project-show-day-job'), JSON.stringify({ repo: work, work: true }))
    const aimed = row('A').replace('facts:', 'repo: day-job\nfacts:')
    const byFolder = await folderPut(await draft({ 'plan.md': PLAN_MD, 'big-a.yaml': aimed }), [], CHAT)
    expect([byFolder.code, byFolder.err]).toEqual([2, expect.stringContaining('day-job is a work repo')])
    await writeFile(join(dir, 'aimed.yaml'), aimed)
    const byRow = await run(['app/demo', 'demo-one', '--row', `@${join(dir, 'aimed.yaml')}`], CHAT).done
    expect([byRow.code, byRow.err]).toEqual([2, expect.stringContaining('day-job is a work repo')])
    // rewriting a row that names a work repo, without its `repo:`, is refused too
    await onOrigin({ 'docs/plan/demo/demo-one.yaml': row('Old').replace('facts:', 'repo: day-job\nfacts:') })
    const seeded = await masterOf()
    expect(seeded).not.toBe(before)
    const moved = await run(['app/demo', 'demo-one', '--row', `@${join(dir, 'one.yaml')}`], CHAT).done
    expect([moved.code, moved.err]).toEqual([2, expect.stringContaining('day-job is a work repo')])
    await projectShow({ work: true })
    const inIt = await run(['app/demo', 'demo-one', '--row', `@${join(dir, 'one.yaml')}`], CHAT).done
    expect([inIt.code, inIt.err]).toEqual([2, expect.stringContaining('app is a work repo')])
    expect(await masterOf()).toBe(seeded)
    // a row already there that names a work repo is not dropped from a chat either
    await projectShow({ work: false })
    await onOrigin({ 'docs/plan/big/plan.md': PLAN_MD, 'docs/plan/big/big-w.yaml': aimed })
    const there = await masterOf()
    const dropped = await folderPut(await draft({}), ['--drop', 'big-w'], CHAT)
    expect([dropped.code, dropped.err]).toEqual([2, expect.stringContaining('day-job is a work repo')])
    expect(await masterOf()).toBe(there)
    await expectClean()
  })

  test('a chat makes no paused plan later, which would end the pause', async () => {
    await projectShow({ work: false })
    await onOrigin({ 'docs/plan/big/plan.md': PLAN_MD })
    await writeFile(join(state, 'plan-list'), JSON.stringify({ plans: [{ plan: 'app/big', status: 'paused' }] }))
    const before = await masterOf()
    const later = PLAN_MD.replace('---\n\nWhy', 'later: {}\n---\n\nWhy')
    const refused = await folderPut(await draft({ 'plan.md': later }), [], CHAT)
    expect([refused.code, refused.err]).toEqual([2, expect.stringContaining('making it later would end that')])
    expect(await masterOf()).toBe(before)
    await expectClean()
  })

  test('a chat starts a later plan only on a message of his, and a dropped key that is no row is named', async () => {
    await projectShow({ work: false })
    const later = PLAN_MD.replace('---\n\nWhy', 'later: {}\n---\n\nWhy')
    await onOrigin({ 'docs/plan/big/plan.md': later })
    const before = await masterOf()
    const folder = await draft({ 'plan.md': PLAN_MD, ...rowFiles(['big-a']) })
    const own = await folderPut(folder, [], { FACTORY_THREAD: '12', FACTORY_MESSAGE: '' })
    expect([own.code, own.err]).toEqual([2, expect.stringContaining('only a message of his starts it')])
    expect(await masterOf()).toBe(before)
    const said = await folderPut(folder, ['--drop', 'big-zz'], CHAT)
    expect(said.code).toBe(0)
    expect(said.out).toContain('not dropped, no such row: big-zz')
    await expectClean()
  })

  test('a chat lands a plan.md alone over no row that names a work repo', async () => {
    await projectShow({ work: false })
    await writeFile(join(state, 'project-show-day-job'), JSON.stringify({ repo: work, work: true }))
    const later = PLAN_MD.replace('---\n\nWhy', 'later: {}\n---\n\nWhy')
    const aimed = row('A').replace('facts:', 'repo: day-job\nfacts:')
    await onOrigin({ 'docs/plan/big/plan.md': later, 'docs/plan/big/big-w.yaml': aimed })
    const before = await masterOf()
    const refused = await folderPut(await draft({ 'plan.md': PLAN_MD }), [], CHAT)
    expect([refused.code, refused.err]).toEqual([2, expect.stringContaining('day-job is a work repo')])
    expect(await masterOf()).toBe(before)
    await expectClean()
  })

  test('a later plan lands and says it files nothing', async () => {
    await writeFile(join(state, 'plan-list'), JSON.stringify({ plans: [{ plan: 'app/big', status: 'later' }] }))
    const later = PLAN_MD.replace('---\n\nWhy', 'later: {}\n---\n\nWhy')
    const landed = await folderPut(await draft({ 'plan.md': later, ...rowFiles(['big-a']) }))
    expect(landed.code).toBe(0)
    expect(landed.out).toContain('filed nothing: the plan is later')
    await expectClean()
  })
})

describe("a work repo's plans", () => {
  const store = () => join(dir, 'data', 'plan-store', 'app.git')
  const stored = (path: string) => git(store(), 'show', `main:${path}`)
  /** all of the work repo that a push, a branch or a file would change */
  const workRepo = async () => ({
    head: await git(work, 'rev-parse', 'HEAD'),
    status: await git(work, 'status', '--porcelain', '--ignored'),
    branches: await git(work, 'branch', '--list'),
    remote: await git(origin, 'for-each-ref'),
  })
  const after = (key: string) => row(key).replace('facts:', `after: [${key}]\nfacts:`)

  beforeEach(async () => {
    await mkdir(join(dir, 'data'), { recursive: true })
    await projectShow({ work: true, planStore: store() })
  })

  test('a chat puts, changes and drops rows there, and the repo is left as it was', async () => {
    const before = await workRepo()
    const folder = await draft({ 'plan.md': PLAN_MD, 'big-a.yaml': row('A'), 'big-b.yaml': after('big-a') })
    const put = await folderPut(folder, [], CHAT)
    expect(put.code).toBe(0)
    expect(put.out).toContain('2 added (big-a, big-b)')
    expect(await stored('docs/plan/big/big-b.yaml')).toBe(after('big-a').trim())
    // what the default branch held is in the store, which the server reads instead of it
    expect(await stored('docs/plan/demo/plan.md')).toBe(PLAN_MD.trim())
    expect(put.out).toContain(`commit: ${await git(store(), 'rev-parse', 'main')}`)

    const changed = await folderPut(await draft({ 'big-a.yaml': row('A, changed') }), ['--drop', 'big-b'], CHAT)
    expect(changed.code).toBe(0)
    expect(changed.out).toContain('1 changed (big-a), 1 dropped (big-b)')
    expect(await git(store(), 'ls-tree', '--name-only', 'main', 'docs/plan/big/')).toBe(
      'docs/plan/big/big-a.yaml\ndocs/plan/big/plan.md',
    )

    await writeFile(join(dir, 'one.yaml'), row('One'))
    const one = await run(['app/demo', 'demo-one', '--row', `@${join(dir, 'one.yaml')}`], CHAT).done
    expect([one.code, one.out]).toEqual([0, expect.stringContaining('added: demo/demo-one')])
    expect(await stored('docs/plan/demo/demo-one.yaml')).toBe(row('One').trim())

    expect(await workRepo()).toEqual(before)
    expect(await calls()).not.toContain('factory land')
    expect(await git(store(), 'worktree', 'list')).not.toContain('plan-put')
    expect(await git(store(), 'branch', '--list', 'plan-put/*')).toBe('')
    await expectClean()
  })

  test('a broken row is not taken into the store, and a host without the data directory is refused', async () => {
    const broken = await draft({ 'plan.md': PLAN_MD, 'big-a.yaml': 'title: One\nnonsense: true\n' })
    const bad = await folderPut(broken, [], CHAT)
    expect([bad.code, bad.err]).toEqual([2, expect.stringContaining('docs/plan/big/big-a.yaml:')])
    expect(await git(store(), 'log', '--format=%s', 'main')).toBe('docs(plan): start the store')

    await projectShow({ work: true, planStore: join(dir, 'gone', 'plan-store', 'app.git') })
    const away = await folderPut(await draft({ 'plan.md': PLAN_MD }), [], CHAT)
    expect([away.code, away.err]).toEqual([2, expect.stringContaining('this is not it')])
    await expectClean()
  })
})
