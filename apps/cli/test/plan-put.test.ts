import { beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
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
  "project show") cat "$LAND_STATE/project-show" ;;
  "issue show") cat "$LAND_STATE/issue-show" ;;
esac
`,
  )
  await writeFile(join(state, 'project-show'), JSON.stringify({ repo: work, branch: 'origin/master' }))
  await writeFile(join(state, 'plan-show'), JSON.stringify({ rows: [] }))
  await onOrigin({
    'project.yaml': 'name: app\nship:\n  - { via: push }\n',
    Makefile: 'check:\n\t@echo ran >> "$(LAND_STATE)/checked"\n',
    'docs/plan/demo/plan.md': PLAN_MD,
  })
  await writeFile(join(dir, 'one.yaml'), row('One'))
})

function put(key: string, file = 'one.yaml', args: string[] = []) {
  const proc = Bun.spawn(['bun', BIN, 'plan', 'put', 'app/demo', key, '--row', `@${join(dir, file)}`, ...args], {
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
    await writeFile(join(state, 'issue-show'), JSON.stringify({ lead: 'lead-9-1', insights: { attempts: 1 } }))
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
    expect(added.err).toContain('land: push: refused')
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
