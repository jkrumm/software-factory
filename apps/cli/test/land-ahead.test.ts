// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { cp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { SlotBody } from '@software-factory/contract'
import { type Batch, lineOf, windowWaitsOn } from '../src/merge-heads.ts'
import { enterLine } from '../src/pid-lock.ts'
import {
  BIN,
  dir,
  git,
  land,
  locks,
  masterOf,
  origin,
  sleepers,
  state,
  until,
  useLandWorld,
  work,
} from './land-support.ts'

/**
 * Several `factory land` runs in one merge line (NL83, NL89): each lead has a worktree of one repo and its own fakes, so a test
 * holds one lead's CI while the others go on.
 */
setDefaultTimeout(120_000)
useLandWorld()

const RUN = 'https://github.com/o/app/actions/runs/1'
const GREEN = '[{"name":"ci","bucket":"pass","link":"https://github.com/o/app/actions/runs/1/job/1"}]'
// the process whose pid holds the window: the test kills it, so its own life never ends the hold on a loaded host
const HELD = '600'
const PENDING = '[{"name":"ci","bucket":"pending","link":"https://github.com/o/app/actions/runs/1/job/1"}]'
const QUEUED =
  '[{"name":"ci","bucket":"pending","state":"QUEUED","link":"https://github.com/o/app/actions/runs/1/job/1"}]'
const RED = '[{"name":"ci","bucket":"fail","link":"https://github.com/o/app/actions/runs/1/job/1"}]'

interface Lead {
  tree: string
  branch: string
  state: string
  start(env?: Record<string, string>, args?: string[]): Run
  set(name: string, text: string): Promise<void>
  /** what its CI answers from now on: the checks, and the run they belong to */
  ci(checks: string): Promise<void>
  calls(): Promise<string>
}
interface Run {
  proc: ReturnType<typeof land>['proc']
  /** what it said on stderr so far */
  said(): string
  says(text: string): Promise<void>
  done: ReturnType<typeof land>['done']
}

/** A lead with one commit that writes `file`, in a worktree cut from the first master. */
async function lead(issue: number, file: string, text = `${file}\n`, pushed = false): Promise<Lead> {
  const branch = `factory/${issue}-1`
  const tree = join(dir, `lead-${issue}`)
  const own = join(dir, `state-${issue}`)
  await git(work, 'worktree', 'add', '--quiet', '-b', branch, tree, 'master')
  await writeFile(join(tree, file), text)
  // plan files alone would be a plan-only land, which proves nothing
  if (file.startsWith('docs/plan/')) await writeFile(join(tree, 'one.txt'), 'one.txt\n')
  await git(tree, 'add', '.')
  await git(tree, 'commit', '--quiet', '-m', `feat: ${file}`)
  // unpushed, the head was never green, so it is proven before the line
  if (pushed) await git(tree, 'push', '--quiet', 'origin', branch)
  await cp(state, own, { recursive: true })
  const set = (name: string, content: string) => writeFile(join(own, name), content)
  await set('rules', '[]')
  await set('number', String(issue))
  return {
    tree,
    branch,
    state: own,
    set,
    async ci(checks) {
      const over = checks !== PENDING
      const conclusion = checks === GREEN ? 'success' : 'failure'
      const run = { status: over ? 'completed' : 'in_progress', conclusion: over ? conclusion : null, url: RUN }
      // the run first: a pending check of a finished run counts as finished
      await set('head-runs', JSON.stringify([run]))
      await set('checks', checks)
    },
    calls: () => readFile(join(own, 'calls'), 'utf8'),
    start(env = {}, args = []) {
      const run = land(args, { LAND_STATE: own, LAND_BRANCH: branch, ...env }, tree, true)
      sleepers.push(run.proc)
      let text = ''
      const reading = (async () => {
        const decoder = new TextDecoder()
        if (run.observedStderr)
          for await (const chunk of run.observedStderr) text += decoder.decode(chunk, { stream: true })
      })()
      const says = async (wanted: string) => {
        await until(async () => text.includes(wanted) || run.proc.exitCode !== null)
        if (run.proc.exitCode !== null) await reading
        if (!text.includes(wanted)) throw new Error(`the land ended before it said "${wanted}":\n${text}`)
      }
      return { proc: run.proc, said: () => text, says, done: run.done }
    },
  }
}

/** Every merge-window report, by the branch's worktree. */
function ledger() {
  const bodies: Record<string, unknown>[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async (request) => {
      bodies.push((await request.json()) as Record<string, unknown>)
      return Response.json({ released: true })
    },
  })
  sleepers.push({ kill: () => void server.stop(true) } as unknown as (typeof sleepers)[number])
  return { bodies, env: { FACTORY_URL: `http://127.0.0.1:${server.port}` } }
}

/** `first` holds the window with its CI still running. */
async function holding(first: Lead): Promise<Run> {
  const holder = Bun.spawn(['sleep', HELD])
  sleepers.push(holder)
  await mkdir(locks, { recursive: true })
  await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
  const run = first.start()
  await run.says('place 1 in line')
  await first.ci(PENDING)
  holder.kill()
  await run.says('lock: holding')
  return run
}

const STACKED = 'which the land ahead stands on'
const ON_TOP = 'is tested for all of them'
/** The pull request of `lead` holds the change ahead: the top of a batch has pushed. */
const pushedOnTop = (lead: Lead) =>
  until(async () => (await git(origin, 'ls-tree', '--name-only', lead.branch, 'one.txt')) === 'one.txt')
const greens = (said: string) => said.match(/land: ci: green on [0-9a-f]+ \(/g)?.length ?? 0
/** The head this land last stacked has its own green run: a count of greens also takes a run on an earlier stack. */
const standingIsGreen = (said: string) => {
  const head = [...said.matchAll(/ahead: ([0-9a-f]+) is the change on top of/g)].at(-1)?.[1]
  return head !== undefined && said.includes(`land: ci: green on ${head} (`)
}
const subjects = async (from: string) =>
  (await git(origin, 'log', '--reverse', '--format=%s', `${from}..master`)).split('\n')

describe('factory land on top of the land ahead', () => {
  for (const style of ['squash', 'rebase-merge'])
    test(`the second land merges on the tree it proved when the first lands by ${style}`, async () => {
      const [first, second] = [await lead(8, 'one.txt'), await lead(9, 'two.txt')]
      await writeFile(join(first.tree, 'more.txt'), 'more\n')
      await git(first.tree, 'add', '.')
      await git(first.tree, 'commit', '--quiet', '-m', 'feat: more')
      await first.set(style, '')
      await second.set(style, '')
      await second.set('pushed-runs', '[{"databaseId":21,"status":"queued"}]')
      const before = await masterOf()
      const reports = ledger()
      const a = await holding(first)
      const b = second.start(reports.env)
      await b.says(ON_TOP)
      // the branch never holds the other change, the pull request does while its CI runs
      expect(await git(second.tree, 'log', '--format=%s', `${before}..${second.branch}`)).toBe('feat: two.txt')
      await until(async () => (await git(origin, 'log', '--format=%s', `${before}..${second.branch}`)).includes('one'))
      await until(async () => (await git(origin, 'log', '--format=%s', `${before}..${second.branch}`)).includes('one'))
      expect(await git(origin, 'log', '--format=%s', `${before}..${second.branch}`)).toBe(
        'feat: two.txt\nfeat: more\nfeat: one.txt',
      )
      // green before the window: once for the branch, once for the head on top
      await until(async () => greens(b.said()) === 2)
      await first.ci(GREEN)
      expect((await a.done).code).toBe(0)
      const landed = await masterOf()
      const result = await b.done
      expect(result.err).toContain('land: ci: proven-tree:')
      expect(result.code).toBe(0)
      expect(await second.calls()).toContain('gh run cancel 21')
      expect(await first.calls()).not.toContain('gh run cancel')
      expect(greens(result.err)).toBe(2)
      expect(await git(origin, 'show', 'master:one.txt')).toBe('one.txt')
      expect((await subjects(landed)).length).toBe(1)
      // the window's review is asked for the lead's own commit on the real master, never for the change ahead
      expect(await git(second.tree, 'log', '--format=%s', `${landed}..HEAD`)).toBe('feat: two.txt')
      expect(await second.calls()).toContain(`--range ${landed}..HEAD`)
      expect(await git(second.tree, 'symbolic-ref', '--short', 'HEAD')).toBe(second.branch)
      expect(reports.bodies[0]).toMatchObject({ exitCode: 0, step: null, ci: 'proven-tree', enteredGreen: false })
    })

  test('a repo naming checks.offMini runs its own merge guard on the proven tree, and a refusal stops the merge', async () => {
    const other = join(dir, 'other')
    await writeFile(
      join(other, 'project.yaml'),
      'name: app\nship:\n  - { via: pr }\nsteps:\n  unit: { make: test-unit, remote: true }\nchecks:\n  fast: make check\n  offMini: [unit]\n',
    )
    // refuses only when told a proven tree, as this repo's guard does on a migration number master uses
    await writeFile(
      join(other, 'Makefile'),
      'merge-guard:\n\t@test -z "$$MERGE_GUARD_PROVEN_TREE" || { echo "$$MERGE_GUARD_PROVEN_TREE" > $(LAND_STATE)/guard-tree; exit 1; }\n',
    )
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', 'chore: a guard')
    await git(other, 'push', '--quiet', 'origin', 'master')
    const [first, second] = [await lead(8, 'one.txt'), await lead(9, 'two.txt')]
    await second.set('squash', '')
    const a = await holding(first)
    const b = second.start()
    await b.says(ON_TOP)
    await until(async () => greens(b.said()) === 2)
    await first.ci(GREEN)
    expect((await a.done).code).toBe(0)
    const result = await b.done
    expect(result.err).toContain('land: ci: proven-tree:')
    expect(result.err).toContain('land: guard: refused: make merge-guard refused')
    expect(result.code).toBe(1)
    expect((await readFile(join(second.state, 'guard-tree'), 'utf8')).trim()).toBe(
      await git(second.tree, 'rev-parse', 'HEAD^{tree}'),
    )
    expect(await second.calls()).not.toContain('gh pr merge')
  })

  test('a change already green takes its place unpushed and runs once, on top of the land ahead', async () => {
    const [first, second] = [await lead(8, 'one.txt'), await lead(9, 'two.txt', undefined, true)]
    await second.set('squash', '')
    const a = await holding(first)
    const b = second.start()
    await b.says(ON_TOP)
    expect(b.said()).toContain('land: line: on the green run')
    await until(async () => greens(b.said()) === 1)
    await first.ci(GREEN)
    expect((await a.done).code).toBe(0)
    const result = await b.done
    expect(result.err).toContain('land: ci: proven-tree:')
    expect(result.code).toBe(0)
    expect(greens(result.err)).toBe(1)
    expect(result.err.match(/land: push: /g)).toHaveLength(2)
  })

  test('a run still going when the first lands is waited for in the window, not started again', async () => {
    const [first, second] = [await lead(8, 'one.txt'), await lead(9, 'two.txt')]
    await second.set('squash', '')
    const a = await holding(first)
    const b = second.start()
    await b.says('place 2 in line')
    await second.ci(PENDING)
    await b.says(ON_TOP)
    await pushedOnTop(second)
    const pushed = await git(origin, 'rev-parse', second.branch)
    await first.ci(GREEN)
    expect((await a.done).code).toBe(0)
    await b.says('waiting for that run')
    // a push would have replaced the run
    expect(await git(origin, 'rev-parse', second.branch)).toBe(pushed)
    await second.ci(GREEN)
    const result = await b.done
    expect(result.err).toContain('land: ci: proven-tree:')
    expect(result.code).toBe(0)
  })

  test('a refusal in the window ends the run it had taken over, and the land with it', async () => {
    const [first, second] = [await lead(8, 'one.txt'), await lead(9, 'two.txt')]
    const a = await holding(first)
    const b = second.start()
    await b.says('place 2 in line')
    await second.ci(PENDING)
    await b.says(ON_TOP)
    await second.set('covered', 'broken')
    await first.ci(GREEN)
    expect((await a.done).code).toBe(0)
    // its CI never ends: the land does all the same, with the pull request back on its own head
    const result = await b.done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
    expect(await git(origin, 'log', '--format=%s', '-1', second.branch)).toBe('feat: two.txt')
    expect(await git(origin, 'ls-tree', '--name-only', second.branch, 'one.txt')).toBe('')
  })

  test('a tracked file edited during the wait stays as it is, and the land ahead is not stood on', async () => {
    const [first, second] = [await lead(8, 'one.txt'), await lead(9, 'two.txt')]
    const holder = Bun.spawn(['sleep', HELD])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const a = first.start()
    await a.says('place 1 in line')
    const b = second.start()
    await b.says('place 2 in line')
    await writeFile(join(second.tree, 'two.txt'), 'edited\n')
    await first.ci(PENDING)
    holder.kill()
    await a.says('lock: holding')
    // a published head is looked at every 20 ms
    await Bun.sleep(1000)
    expect(b.said()).not.toContain('land: ahead:')
    expect(await readFile(join(second.tree, 'two.txt'), 'utf8')).toBe('edited\n')
  })

  test('a release waiting in the line is stacked over, and gets the window after the batch that passed it', async () => {
    const [first, second, third] = [await lead(8, 'one.txt'), await lead(9, 'two.txt'), await lead(10, 'three.txt')]
    await second.set('squash', '')
    await third.set('squash', '')
    const a = await holding(first)
    const saw = join(dir, 'release-saw')
    const release = Bun.spawn(
      [
        'bun',
        BIN,
        'merge-lock',
        '--project',
        'app',
        '--',
        'sh',
        '-c',
        `git -C "${origin}" ls-tree --name-only master > "${saw}"`,
      ],
      {
        env: {
          ...process.env,
          FACTORY_DEPLOY_LOCK_DIR: locks,
          FACTORY_DEPLOY_LOCK_POLL_MS: '20',
          FACTORY_URL: 'http://127.0.0.1:1',
        },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    sleepers.push(release)
    const queue = join(locks, 'app.merge.queue')
    await until(async () => (await readdir(queue)).length === 2)
    const b = second.start()
    await b.says(ON_TOP)
    await until(async () => greens(b.said()) === 2)
    const batch = await readFile(join(locks, 'app.merge.heads.batch'), 'utf8')
    expect((JSON.parse(batch) as { members: unknown[] }).members).toHaveLength(2)
    expect(existsSync(saw)).toBe(false)
    // behind the batch: it stacks too, but no second batch takes it past the release
    const c = third.start()
    await c.says(STACKED)
    await first.ci(GREEN)
    expect((await a.done).code).toBe(0)
    const result = await b.done
    expect(result.err).toContain('land: ci: proven-tree:')
    expect(result.code).toBe(0)
    expect(await release.exited).toBe(0)
    expect((await c.done).code).toBe(0)
    const released = await readFile(saw, 'utf8')
    expect(released).toContain('two.txt')
    expect(released).not.toContain('three.txt')
  })

  test('the first turns red: the second falls back to master and runs in full', async () => {
    const [first, second] = [await lead(8, 'one.txt'), await lead(9, 'two.txt')]
    const before = await masterOf()
    const a = await holding(first)
    const b = second.start()
    await b.says(ON_TOP)
    await until(async () => greens(b.said()) === 2)
    await first.ci(RED)
    expect((await a.done).code).toBe(1)
    const result = await b.done
    expect(result.err).not.toContain('proven-tree')
    expect(result.code).toBe(0)
    expect(greens(result.err)).toBe(3)
    expect(await subjects(before)).toEqual(['feat: two.txt'])
  })

  test('a red run on top of a proven first is the second’s: it leaves while the first still holds the window', async () => {
    const [first, second] = [await lead(8, 'one.txt'), await lead(9, 'two.txt')]
    const a = await holding(first)
    const b = second.start()
    await b.says('place 2 in line')
    await second.ci(RED)
    await b.says(ON_TOP)
    const result = await b.done
    expect(result.err).toContain('land: ci: refused: the change of this land is red: ci failed')
    expect(result.code).toBe(1)
    expect(a.proc.exitCode).toBeNull()
    await first.ci(GREEN)
    expect((await a.done).code).toBe(0)
    expect(await git(origin, 'ls-tree', '--name-only', 'master', 'two.txt')).toBe('')
  })

  test('master takes a commit from outside in between: the second runs again', async () => {
    const [first, second] = [await lead(8, 'one.txt'), await lead(9, 'two.txt')]
    const other = join(dir, 'other')
    await first.set(
      'after-merge',
      `cd "${other}" && git pull -q --rebase origin master && echo o > outside.txt && git add . && git commit -q -m 'chore: outside' && git push -q origin master\n`,
    )
    const a = await holding(first)
    const b = second.start()
    await b.says(ON_TOP)
    await until(async () => greens(b.said()) === 2)
    await first.ci(GREEN)
    expect((await a.done).code).toBe(0)
    const result = await b.done
    expect(result.err).not.toContain('proven-tree')
    expect(result.code).toBe(0)
    expect(greens(result.err)).toBe(3)
    expect(await git(origin, 'show', 'master:outside.txt')).toBe('o')
    expect(await git(origin, 'show', 'master:two.txt')).toBe('two.txt')
  })

  test('a conflict with the change ahead does not end the wait', async () => {
    const [first, second] = [await lead(8, 'same.txt', 'first\n'), await lead(9, 'same.txt', 'second\n')]
    const a = await holding(first)
    const b = second.start()
    await b.says('land: ahead: not on top of')
    expect(b.proc.exitCode).toBeNull()
    expect(await git(second.tree, 'symbolic-ref', '--short', 'HEAD')).toBe(second.branch)
    await first.ci(RED)
    expect((await a.done).code).toBe(1)
    const result = await b.done
    expect(result.code).toBe(0)
    expect(await git(origin, 'show', 'master:same.txt')).toBe('second')
  })

  test('a push repo runs its check on top of the first, and not again once the first is pushed', async () => {
    const other = join(dir, 'other')
    await writeFile(join(other, 'project.yaml'), 'name: app\nship:\n  - { via: push }\n')
    await writeFile(
      join(other, 'Makefile'),
      'check:\n\t@echo run >> $(LAND_STATE)/checked; echo "$(FACTORY_LANDING)" >> $(LAND_STATE)/landing; while [ -e $(LAND_STATE)/hold ]; do sleep 0.05; done; test ! -e $(LAND_STATE)/fail\n',
    )
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', 'chore: ships by push')
    await git(other, 'push', '--quiet', 'origin', 'master')
    const [first, second] = [await lead(8, 'one.txt'), await lead(9, 'two.txt')]
    await first.set('hold', '')
    const reports = ledger()
    const a = first.start()
    await until(async () => existsSync(join(first.state, 'checked')))
    const b = second.start(reports.env)
    await b.says(ON_TOP)
    await until(async () => existsSync(join(second.state, 'checked')))
    await rm(join(first.state, 'hold'))
    expect((await a.done).code).toBe(0)
    const result = await b.done
    expect(result.err).toContain('land: ci: proven-tree:')
    expect(result.code).toBe(0)
    expect(await readFile(join(second.state, 'checked'), 'utf8')).toBe('run\n')
    expect(await readFile(join(second.state, 'landing'), 'utf8')).toBe('line\n')
    expect(await masterOf()).toBe(await git(second.tree, 'rev-parse', second.branch))
    expect(await git(origin, 'show', 'master:one.txt')).toBe('one.txt')
    expect(reports.bodies[0]).toMatchObject({ exitCode: 0, ci: 'proven-tree' })
  })

  test('the line check of a batch top, which the window holder waits on, asks for its slot as the window step does', async () => {
    const other = join(dir, 'other')
    await writeFile(join(other, 'project.yaml'), 'name: app\nship:\n  - { via: push }\n')
    await writeFile(
      join(other, 'Makefile'),
      `check:\n\t@echo "$(FACTORY_LANDING)" >> $(LAND_STATE)/landing; FACTORY_SLOT_REMOTE=0 bun ${BIN} slot run --name probe -- true\n`,
    )
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', 'chore: ships by push')
    await git(other, 'push', '--quiet', 'origin', 'master')
    const [first, second] = [await lead(8, 'one.txt'), await lead(9, 'two.txt')]
    const asked: { cwd: string; landing: string | undefined }[] = []
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch: async (request) => {
        const { pathname } = new URL(request.url)
        if (pathname === '/slots/green') return Response.json({ green: null })
        if (request.method !== 'PUT') return Response.json({ released: true })
        const body = SlotBody.parse(await request.json())
        asked.push({ cwd: basename(body.cwd ?? ''), landing: body.landing })
        const granted = { granted: true, slot: 1, leaseMs: 30_000, ahead: 0, runMs: 60_000, why: null }
        return Response.json({ id: 'c', name: body.name, ...granted, host: 'mini', remote: null })
      },
    })
    sleepers.push({ kill: () => void server.stop(true) } as unknown as (typeof sleepers)[number])
    const holder = Bun.spawn(['sleep', HELD])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const env = {
      // the slot this suite itself runs in would keep the check's `slot run` from asking for one
      FACTORY_SLOT_ACTIVE: '',
      FACTORY_SLOT_HOLDER: '',
      FACTORY_URL: `http://127.0.0.1:${server.port}`,
      FACTORY_TOKEN: 'test',
      FACTORY_LAND_GATHER_MS: '600000',
    }
    const a = first.start(env)
    await a.says('place 1 in line')
    const b = second.start(env)
    await b.says('place 2 in line')
    // master moves by hand, so neither has a proven tree: the holder declares both and waits for the top's check
    await git(other, 'commit', '--quiet', '--allow-empty', '-m', 'chore: outside')
    await writeFile(join(other, 'outside.txt'), 'o\n')
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', 'chore: outside file')
    await git(other, 'push', '--quiet', 'origin', 'master')
    holder.kill()
    expect((await a.done).code).toBe(0)
    expect((await b.done).code).toBe(0)
    expect(a.said()).toContain('waits for the run on the top of 2 lands')
    expect(asked).toEqual([{ cwd: 'lead-9', landing: 'window' }])
    expect(await readFile(join(second.state, 'landing'), 'utf8')).toBe('line\n')
  })

  test('only a batch top with a live land under it, or a holder that waits for its own run ahead, is waited on', async () => {
    const queue = join(dir, 'q.queue')
    const heads = join(dir, 'q.heads')
    await mkdir(queue, { recursive: true })
    const [below, top] = [enterLine(queue, 1), enterLine(queue, 2)]
    if (!('entry' in below) || !('entry' in top)) throw new Error('no line')
    const line = lineOf({ queue, heads, entry: top.entry })
    const tree = 'a'.repeat(40)
    const members = [below, top].map(({ entry }) => ({ entry, tree }))
    const batch = (next: Batch) => line.holdBatch((setBatch) => setBatch(next))
    expect(windowWaitsOn(line.ref)).toBe(false)
    batch({ base: 'master', suspects: [], members })
    expect(windowWaitsOn(line.ref)).toBe(true)
    expect(windowWaitsOn(lineOf({ queue, heads, entry: below.entry }).ref)).toBe(false)
    batch({ base: 'master', suspects: [], members, verdict: 'green' })
    expect(windowWaitsOn(line.ref)).toBe(false)
    // the batch run ahead: no holder stands under it until it takes its place
    batch({ base: 'master', suspects: [], members: members.slice(0, 1), next: { members } })
    expect(windowWaitsOn(line.ref)).toBe(false)
    line.awaitOwnRun()
    expect(windowWaitsOn(line.ref)).toBe(true)
    expect(windowWaitsOn('')).toBe(false)
  })

  test('a check the window runs sees FACTORY_LANDING=window, not the value the land was started with', async () => {
    const other = join(dir, 'other')
    await writeFile(join(other, 'project.yaml'), 'name: app\nship:\n  - { via: push }\n')
    await writeFile(join(other, 'Makefile'), 'check:\n\t@echo "$(FACTORY_LANDING)" >> $(LAND_STATE)/checked\n')
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', 'chore: ships by push')
    await git(other, 'push', '--quiet', 'origin', 'master')
    const lone = await lead(10, 'ten.txt')
    const reports = ledger()
    const run = land(
      ['--no-ci'],
      { LAND_STATE: lone.state, LAND_BRANCH: lone.branch, FACTORY_LANDING: 'leak', ...reports.env },
      lone.tree,
    )
    expect((await run.done).code).toBe(0)
    expect(await readFile(join(lone.state, 'checked'), 'utf8')).toBe('window\n')
  })

  test('the merge guard sees no FACTORY_LANDING, not even the value the land was started with', async () => {
    const other = join(dir, 'other')
    await writeFile(join(other, 'project.yaml'), 'name: app\nship:\n  - { via: pr }\n')
    await writeFile(join(other, 'Makefile'), 'merge-guard:\n\t@echo "$(FACTORY_LANDING)" >> $(LAND_STATE)/guard\n')
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', 'chore: ships by pull request')
    await git(other, 'push', '--quiet', 'origin', 'master')
    const lone = await lead(11, 'eleven.txt')
    await lone.ci(GREEN)
    const reports = ledger()
    const run = land(
      [],
      { LAND_STATE: lone.state, LAND_BRANCH: lone.branch, FACTORY_LANDING: 'leak', ...reports.env },
      lone.tree,
    )
    expect((await run.done).code).toBe(0)
    // the guard runs before the window and again in it: every run sees an empty value
    expect((await readFile(join(lone.state, 'guard'), 'utf8')).trim()).toBe('')
  })

  test('a push repo whose first fails stops the check on top of it and checks the head on master', async () => {
    const other = join(dir, 'other')
    await writeFile(join(other, 'project.yaml'), 'name: app\nship:\n  - { via: push }\n')
    await writeFile(
      join(other, 'Makefile'),
      'check:\n\t@ls one.txt two.txt 2>/dev/null | tr "\\n" " " >> $(LAND_STATE)/checked; echo >> $(LAND_STATE)/checked; while [ -e $(LAND_STATE)/hold ]; do sleep 0.05; done; test ! -e $(LAND_STATE)/fail\n',
    )
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', 'chore: ships by push')
    await git(other, 'push', '--quiet', 'origin', 'master')
    const [first, second] = [await lead(8, 'one.txt'), await lead(9, 'two.txt')]
    await first.set('hold', '')
    await first.set('fail', '')
    await second.set('hold', '')
    const a = first.start()
    await until(async () => existsSync(join(first.state, 'checked')))
    const b = second.start()
    await until(async () => existsSync(join(second.state, 'checked')))
    await rm(join(first.state, 'hold'))
    expect((await a.done).code).toBe(1)
    // the check on top is stopped, not waited for: it still holds when the one on master starts
    await until(async () => (await readFile(join(second.state, 'checked'), 'utf8')).split('\n').length === 3)
    await rm(join(second.state, 'hold'))
    const result = await b.done
    expect(result.code).toBe(0)
    expect((await readFile(join(second.state, 'checked'), 'utf8')).split('\n').map((line) => line.trim())).toEqual([
      'one.txt two.txt',
      'two.txt',
      '',
    ])
    expect(await git(origin, 'ls-tree', '--name-only', 'master', 'one.txt')).toBe('')
  })

  /**
   * Four lands, green before, wait for a window that another process holds; master then moves by hand, so none of the
   * four has a green run of the tree it will merge.
   */
  async function four(
    breaks?: string,
    hangTop = false,
    count = 4,
    jobLog?: string,
    queueTop = false,
    changes: [string, string?][] = [['one.txt'], ['two.txt'], ['three.txt'], ['four.txt']],
  ) {
    const leads: Lead[] = []
    for (const [at, [file, text]] of changes.slice(0, count).entries()) leads.push(await lead(8 + at, file, text))
    for (const each of leads) await each.set('squash', '')
    const holder = Bun.spawn(['sleep', HELD])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const reports = ledger()
    const runs: Run[] = []
    for (const each of leads) {
      // a batch is what stood in line, never what stacked before a clock ran out on a loaded host
      const run = each.start({ ...reports.env, FACTORY_LAND_GATHER_MS: '600000', FACTORY_LAND_PROVE_AFTER_MS: '0' })
      await run.says(`place ${runs.length + 1} in line`)
      runs.push(run)
    }
    const other = join(dir, 'other')
    await writeFile(join(other, 'outside.txt'), 'o\n')
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', 'chore: outside')
    await git(other, 'push', '--quiet', 'origin', 'master')
    if (breaks) {
      for (const each of leads) {
        await each.set('red', RED)
        await each.set('breaks', breaks)
      }
    }
    // before the line moves: a land may read its job's log as soon as it does
    if (jobLog) await (leads[1] as Lead).set('job-log', jobLog)
    // the top's run never ends; the run it made before the line has
    if (hangTop) await (leads[3] as Lead).ci(PENDING)
    // the top's job waits for a runner, so its run is proven on the step hosts (the fake slot passes every step)
    if (queueTop) {
      const top = leads[3] as Lead
      await top.set('head-runs', JSON.stringify([{ status: 'queued', conclusion: null, url: RUN }]))
      await top.set('checks', QUEUED)
    }
    holder.kill()
    return { leads, runs, reports }
  }
  const batches = (runs: Run[]) =>
    runs.flatMap((run) => [...run.said().matchAll(/ahead: top of ([0-9]+) lands/g)].map((found) => Number(found[1])))

  test('four waiting green lands: one run, four merges, and the last gives the proven tree', async () => {
    const { leads, runs, reports } = await four()
    for (const run of runs) expect((await run.done).code).toBe(0)
    expect(batches(runs)).toEqual([4])
    const words = reports.bodies.map((body) => body.ci)
    expect(words).toEqual(['batch-tree', 'batch-tree', 'batch-tree', 'proven-tree'])
    const top = /ahead: top of 4 lands: ([0-9a-f]+)/.exec(runs[3]?.said() ?? '')?.[1] as string
    expect(await git(origin, 'rev-parse', 'master^{tree}')).toBe(
      await git(leads[3]?.tree as string, 'rev-parse', `${top}^{tree}`),
    )
  })

  const ROWS = 'docs/plan/p/a.yaml'
  const rows = (first: string, last: string) =>
    [first, 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', last, ''].join('\n')

  /** A commit pushed straight to master beside the line, as the hygiene pass pushes its plan files. */
  async function pushed(files: Record<string, string>): Promise<void> {
    const other = join(dir, 'other')
    await git(other, 'pull', '--quiet', '--rebase', 'origin', 'master')
    for (const [file, text] of Object.entries(files)) {
      await mkdir(dirname(join(other, file)), { recursive: true })
      await writeFile(join(other, file), text)
    }
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', 'chore(plan): move closed rows to done/')
    await git(other, 'push', '--quiet', 'origin', 'master')
  }

  /** Four lands whose top still runs; master takes `move` while the first holds the window on their batch. */
  async function movedUnderTheWindow(move: Record<string, string>, changes?: [string, string?][]) {
    const made = await four(undefined, true, 4, undefined, false, changes)
    await (made.runs[0] as Run).says('waits for the run on the top of 4 lands')
    await pushed(move)
    await (made.leads[3] as Lead).ci(GREEN)
    return made
  }

  test('a plan-only push under the window keeps a green batch of four', async () => {
    const { leads, runs, reports } = await movedUnderTheWindow({ 'docs/plan/p/done/b.yaml': 'b\n' })
    for (const run of runs) expect((await run.done).code).toBe(0)
    expect(runs[0]?.said()).toContain('moved under the window')
    expect(batches(runs)).toEqual([4])
    expect(reports.bodies.map((body) => body.ci)).toEqual(['batch-tree', 'batch-tree', 'batch-tree', 'proven-tree'])
    // one green run each, before the line: the top's run is the only other
    expect(runs.map((run) => greens(run.said()))).toEqual([1, 1, 1, 2])
    const top = /ahead: top of 4 lands: ([0-9a-f]+)/.exec(runs[3]?.said() ?? '')?.[1] as string
    expect(
      await git(origin, 'diff', '--name-only', await git(leads[3]?.tree as string, 'rev-parse', top), 'master'),
    ).toBe('docs/plan/p/done/b.yaml')
  })

  test('a push that also touches a file outside the plan folder drops the proof', async () => {
    const { runs } = await movedUnderTheWindow({ 'docs/plan/p/done/b.yaml': 'b\n', 'outside-2.txt': 'o\n' })
    for (const run of runs) expect((await run.done).code).toBe(0)
    expect(runs[0]?.said()).not.toContain('only plan files moved')
    // the lands behind stand on the new head and run again
    expect(batches(runs).length).toBeGreaterThan(1)
  })

  /** `ROWS` on master before any lead is cut. */
  async function withRows() {
    await git(work, 'checkout', '--quiet', 'master')
    await git(work, 'pull', '--quiet', '--ff-only', 'origin', 'master')
    await mkdir(dirname(join(work, ROWS)), { recursive: true })
    await writeFile(join(work, ROWS), rows('a', 'k'))
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '-m', 'chore: rows')
    await git(work, 'push', '--quiet', 'origin', 'master')
    await git(join(dir, 'other'), 'pull', '--quiet', '--rebase', 'origin', 'master')
  }
  const OWN_ROWS: [string, string?][] = [[ROWS, rows('A', 'k')], ['two.txt'], ['three.txt'], ['four.txt']]

  test('a plan file both the land and the move changed is a differing blob: the proof is dropped', async () => {
    await withRows()
    const { runs } = await movedUnderTheWindow({ [ROWS]: rows('a', 'K') }, OWN_ROWS)
    for (const run of runs) expect((await run.done).code).toBe(0)
    expect(runs[0]?.said()).not.toContain('only plan files moved')
    expect(batches(runs).length).toBeGreaterThan(1)
  })

  test('a plan move that conflicts with a land refuses as a conflict', async () => {
    await withRows()
    const { runs } = await movedUnderTheWindow({ [ROWS]: rows('Z', 'k') }, OWN_ROWS)
    const result = await (runs[0] as Run).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: rebase: refused: the rebase onto origin/master stopped on a conflict')
  })

  test('a batch whose top is proven on the step hosts reports step-hosts for every member', async () => {
    const other = join(dir, 'other')
    await writeFile(
      join(other, 'project.yaml'),
      'name: app\nship:\n  - { via: pr }\nsteps:\n  unit: { make: test-unit, remote: true }\nchecks:\n  fast: make check\n  offMini:\n    - { step: unit, jobs: [ci] }\n',
    )
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', 'chore: a gate')
    await git(other, 'push', '--quiet', 'origin', 'master')
    const { runs, reports } = await four(undefined, false, 4, undefined, true)
    for (const run of runs) expect((await run.done).code).toBe(0)
    expect(reports.bodies.map((body) => body.ci)).toEqual(['step-hosts', 'step-hosts', 'step-hosts', 'step-hosts'])
  })

  for (const [place, broken] of ['two.txt', 'three.txt', 'four.txt'].entries())
    test(`a red top finds the breaking land (${broken}) and merges the other three`, async () => {
      const { runs } = await four(broken)
      const codes: number[] = []
      for (const run of runs) codes.push((await run.done).code)
      expect(codes).toEqual([0, 1, 2, 3].map((at) => (at === place + 1 ? 1 : 0)))
      expect(runs[place + 1]?.said()).toContain('land: ci: refused')
      expect(await git(origin, 'ls-tree', '--name-only', 'master', broken)).toBe('')
      for (const file of ['one.txt', 'two.txt', 'three.txt', 'four.txt'].filter((each) => each !== broken))
        expect(await git(origin, 'show', `master:${file}`)).toBe(file)
    })

  test('in a batch of three the red second leaves with the job named before the window is its own', async () => {
    const { runs } = await four(
      'two.txt',
      false,
      3,
      '2026-01-01T00:00:00.0000000Z line budget exceeded\n2026-01-01T00:00:01.0000000Z ##[error]Process completed with exit code 1.\n2026-01-01T00:00:02.0000000Z Post job cleanup.\n',
    )
    const [first, second, third] = await Promise.all(runs.map((run) => run.done))
    expect([first?.code, second?.code, third?.code]).toEqual([0, 1, 0])
    expect(second?.err).toContain('land: ci: refused: the change of this land is red: ci failed')
    expect(second?.err).toContain('https://github.com/o/app/actions/runs/1/job/1')
    expect(second?.err).toContain('line budget exceeded')
    expect(second?.err).not.toContain('Post job cleanup')
    expect(second?.err).not.toContain('lock: holding')
    // the third was red on a red tree: nobody could say whose that was, so it stayed
    expect(third?.err).not.toContain('the change of this land is red')
    expect(await git(origin, 'ls-tree', '--name-only', 'master', 'two.txt')).toBe('')
    for (const file of ['one.txt', 'three.txt']) expect(await git(origin, 'show', `master:${file}`)).toBe(file)
  })

  test('with the tree under it never green, a land with a red run keeps its place', async () => {
    const [first, second] = [await lead(8, 'one.txt'), await lead(9, 'two.txt')]
    await second.set('squash', '')
    const holder = Bun.spawn(['sleep', HELD])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const a = first.start()
    await a.says('place 1 in line')
    const b = second.start()
    await b.says('place 2 in line')
    // master moves, so the first land's head in the window is a tree nobody has judged
    const other = join(dir, 'other')
    await writeFile(join(other, 'outside.txt'), 'o\n')
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', 'chore: outside')
    await git(other, 'push', '--quiet', 'origin', 'master')
    await first.ci(PENDING)
    await second.ci(PENDING)
    holder.kill()
    await b.says(ON_TOP)
    await pushedOnTop(second)
    await second.ci(RED)
    await b.says('land: ahead: CI on')
    // the run on top is red and the wait goes on: a published verdict is looked at every 20 ms
    await Bun.sleep(1000)
    if (b.proc.exitCode !== null) throw new Error(`the land ended:\n${b.said()}`)
    await second.ci(GREEN)
    await first.ci(RED)
    expect((await a.done).code).toBe(1)
    const result = await b.done
    expect(result.err).not.toContain('the change of this land is red')
    expect(result.err).toContain('lock: holding')
    expect(result.code).toBe(0)
  })

  test('a tree already read red is not run a second time in the window', async () => {
    const only = await lead(8, 'one.txt')
    const holder = Bun.spawn(['sleep', HELD])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const run = only.start()
    await run.says('place 1 in line')
    const other = join(dir, 'other')
    await writeFile(join(other, 'outside.txt'), 'o\n')
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', 'chore: outside')
    await git(other, 'push', '--quiet', 'origin', 'master')
    await git(only.tree, 'fetch', '--quiet', 'origin', 'master')
    // the tree the window's rebase makes, as another land's run read it
    const tree = (await git(only.tree, 'merge-tree', '--write-tree', 'origin/master', 'HEAD')).split('\n')[0] as string
    await mkdir(join(locks, 'app.merge.trees'), { recursive: true })
    await writeFile(
      join(locks, 'app.merge.trees', tree),
      JSON.stringify({ green: false, job: 'unit', tail: 'boom', url: RUN }),
    )
    const before = (await only.calls()).length
    holder.kill()
    const result = await run.done
    expect(result.code).toBe(1)
    expect(result.err).toContain(`it is not run again: unit (${RUN})`)
    expect(result.err).toContain('boom')
    const inWindow = (await only.calls()).slice(before)
    expect(inWindow).not.toContain('gh pr checks')
    expect(inWindow).not.toContain('gh pr merge')
    expect(await git(origin, 'rev-parse', only.branch)).not.toBe(await git(only.tree, 'rev-parse', 'HEAD'))
  })

  test('the top is killed before its verdict: the holder stops waiting, and the rest still lands', async () => {
    const { runs } = await four(undefined, true)
    const top = runs[3] as Run
    await top.says(ON_TOP)
    top.proc.kill('SIGKILL')
    for (const run of runs.slice(0, 3)) expect((await run.done).code).toBe(0)
    for (const file of ['one.txt', 'two.txt', 'three.txt'])
      expect(await git(origin, 'show', `master:${file}`)).toBe(file)
    expect(await git(origin, 'ls-tree', '--name-only', 'master', 'four.txt')).toBe('')
  })

  test('master moved by hand while the batch is merging: nothing more merges on the old proof', async () => {
    const other = join(dir, 'other')
    const { leads, runs } = await four()
    await (leads[0] as Lead).set(
      'after-merge',
      `cd "${other}" && git pull -q --rebase origin master && echo h > hand.txt && git add . && git commit -q -m 'chore: hand' && git push -q origin master\n`,
    )
    for (const run of runs) expect((await run.done).code).toBe(0)
    // the hand commit is in no proven tree: whoever holds the window next has a new run made
    expect(batches(runs).length).toBeGreaterThan(1)
    for (const file of ['one.txt', 'two.txt', 'three.txt', 'four.txt', 'hand.txt'])
      expect(await git(origin, 'ls-tree', '--name-only', 'master', file)).toBe(file)
  })

  /** The first batch is the holder and the second, whose run goes on; the third, stacked on it, is the next one. */
  async function twoBatches() {
    const [first, second, third] = [await lead(8, 'one.txt'), await lead(9, 'two.txt'), await lead(10, 'three.txt')]
    for (const each of [first, second, third]) await each.set('squash', '')
    const reports = ledger()
    const holder = Bun.spawn(['sleep', HELD])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const a = first.start(reports.env)
    await a.says('place 1 in line')
    await first.ci(PENDING)
    holder.kill()
    await a.says('lock: holding')
    const b = second.start(reports.env)
    await b.says('place 2 in line')
    await second.ci(PENDING)
    await b.says(ON_TOP)
    const c = third.start(reports.env)
    await c.says('place 3 in line')
    await third.ci(PENDING)
    await c.says('top of the next batch of 1')
    return { first, second, third, a, b, c, reports }
  }

  test('the next batch starts its run while the first is unfinished, and merges on it with no further run', async () => {
    const { first, second, third, a, b, c, reports } = await twoBatches()
    await third.ci(GREEN)
    await second.ci(GREEN)
    await first.ci(GREEN)
    for (const run of [a, b, c]) expect((await run.done).code).toBe(0)
    expect(reports.bodies.map((body) => body.ci).slice(1)).toEqual(['proven-tree', 'proven-tree'])
    // the run it made before the line and the one ahead of its turn: none in the window
    expect(greens(c.said())).toBe(2)
    expect(await git(origin, 'show', 'master:three.txt')).toBe('three.txt')
  })

  test('a red first batch cancels the run ahead, and the lands behind stack again', async () => {
    const { first, second, third, a, b, c } = await twoBatches()
    const running = { databaseId: 77, status: 'in_progress', createdAt: new Date().toISOString() }
    await third.set('pushed-runs', JSON.stringify([running]))
    await second.set('red', RED)
    await second.set('breaks', 'two.txt')
    await second.ci(RED)
    await c.says('its run is cancelled')
    await until(async () => (await third.calls()).includes('run cancel 77'))
    await third.ci(GREEN)
    await first.ci(GREEN)
    expect((await a.done).code).toBe(0)
    expect((await b.done).code).toBe(1)
    expect((await c.done).code).toBe(0)
    expect(await git(origin, 'show', 'master:three.txt')).toBe('three.txt')
    expect(await git(origin, 'ls-tree', '--name-only', 'master', 'two.txt')).toBe('')
  })

  test('the land ahead is killed: the one on top of it drops the proof and stands on the next', async () => {
    const [first, second, third] = [await lead(8, 'one.txt'), await lead(9, 'two.txt'), await lead(10, 'three.txt')]
    const a = await holding(first)
    const b = second.start()
    await b.says(ON_TOP)
    const c = third.start()
    await c.says(STACKED)
    b.proc.kill('SIGKILL')
    await b.done
    await c.says('back on origin/master')
    await until(async () => c.said().split(STACKED).length === 3)
    // green on the tree it stands on now, before the land ahead lands: the run on the killed land's tree does not count
    await until(async () => standingIsGreen(c.said()))
    await first.ci(GREEN)
    expect((await a.done).code).toBe(0)
    const result = await c.done
    expect(result.err).toContain('land: ci: proven-tree:')
    expect(result.code).toBe(0)
    expect(await git(origin, 'ls-tree', '--name-only', 'master', 'two.txt')).toBe('')
  })

  test('a base that requires a check on the merged head: nothing is proven before the window', async () => {
    const [first, second] = [await lead(8, 'one.txt'), await lead(9, 'two.txt')]
    await second.set('rules', '[{"type":"required_status_checks"}]')
    const a = await holding(first)
    const b = second.start()
    await b.says('requires a status check on the merged head itself')
    await first.ci(GREEN)
    expect((await a.done).code).toBe(0)
    const result = await b.done
    expect(result.code).toBe(0)
    expect(result.err).not.toContain(STACKED)
  })

  test('a land stopped on top of the first leaves neither its branch nor its pull request holding the other change', async () => {
    const [first, second] = [await lead(8, 'one.txt'), await lead(9, 'two.txt')]
    await holding(first)
    const b = second.start()
    await b.says(ON_TOP)
    b.proc.kill('SIGTERM')
    expect((await b.done).code).toBe(143)
    expect(await git(second.tree, 'symbolic-ref', '--short', 'HEAD')).toBe(second.branch)
    const own = await git(second.tree, 'rev-parse', 'HEAD')
    expect(await git(origin, 'rev-parse', second.branch)).toBe(own)
    expect(await git(second.tree, 'ls-files', 'one.txt')).toBe('')
  })

  test('a land killed on top of the first is back on its branch when it runs again', async () => {
    const [first, second] = [await lead(8, 'one.txt'), await lead(9, 'two.txt')]
    const before = await masterOf()
    const a = await holding(first)
    const b = second.start()
    await b.says(ON_TOP)
    await pushedOnTop(second)
    b.proc.kill('SIGKILL')
    await b.done
    await first.ci(RED)
    expect((await a.done).code).toBe(1)
    const own = await git(second.tree, 'rev-parse', second.branch)
    expect(await git(origin, 'rev-parse', second.branch)).not.toBe(own)
    // refused before it pushes anything of its own: the pull request no longer holds the other change all the same
    await second.set('covered', 'broken')
    expect((await second.start().done).code).toBe(1)
    expect(await git(second.tree, 'symbolic-ref', '--short', 'HEAD')).toBe(second.branch)
    expect(await git(origin, 'rev-parse', second.branch)).toBe(own)
    await cp(join(state, 'covered'), join(second.state, 'covered'))
    const again = await second.start().done
    expect(again.code).toBe(0)
    expect(await subjects(before)).toEqual(['feat: two.txt'])
  })
})

const MASTER_RED = '[{"status":"completed","conclusion":"failure","url":"https://ci/m"}]'
const MASTER_GREEN = '[{"status":"completed","conclusion":"success","url":"https://ci/m"}]'
/** A land that nothing may stack on another's run, so the order it merges in is its place in the line. */
const ALONE = '[{"type":"required_status_checks"}]'

describe('the land that fixes a red default branch', () => {
  async function three() {
    const [first, second, third] = [await lead(8, 'one.txt'), await lead(9, 'two.txt'), await lead(10, 'three.txt')]
    for (const each of [second, third]) {
      await each.set('rules', ALONE)
      await each.set('squash', '')
    }
    await first.set('squash', '')
    return { first, second, third }
  }

  for (const [base, order] of [
    ['red', ['feat: one.txt', 'feat: three.txt', 'feat: two.txt']],
    ['green', ['feat: one.txt', 'feat: two.txt', 'feat: three.txt']],
  ] as const)
    test(`--allow-red joining last on a ${base} base is served ${base === 'red' ? 'next' : 'last'}`, async () => {
      const { first, second, third } = await three()
      const before = await masterOf()
      const a = await holding(first)
      const b = second.start()
      await b.says('place 2 in line')
      if (base === 'red') await third.set('master-runs', MASTER_RED)
      const c = third.start({}, ['--allow-red'])
      await c.says(base === 'red' ? 'place 1 in line' : 'place 3 in line')
      await first.ci(GREEN)
      for (const run of [a, b, c]) expect((await run.done).code).toBe(0)
      const files = await git(origin, 'log', '--reverse', '--format=', '--name-only', `${before}..master`)
      expect(files.split('\n').filter(Boolean)).toEqual(order.map((subject) => subject.replace('feat: ', '')))
      expect(c.said().includes('first behind the holder')).toBe(base === 'red')
    })

  test('a land that arrives behind the fix pushes nothing and starts no CI run until the fix is merged', async () => {
    const { first, second, third } = await three()
    const before = await masterOf()
    const a = await holding(first)
    await third.set('master-runs', MASTER_RED)
    await third.set('on-merge', `echo '${MASTER_GREEN}' > "${second.state}/master-runs"\n`)
    const c = third.start({}, ['--allow-red'])
    await c.says('place 1 in line')
    await second.set('master-runs', MASTER_RED)
    const b = second.start()
    await b.says('no CI run starts until it has landed')
    expect(await second.calls()).not.toContain('gh pr checks')
    expect(await git(origin, 'for-each-ref', '--format=%(refname)', `refs/heads/${second.branch}`)).toBe('')
    await first.ci(GREEN)
    for (const run of [a, c, b]) expect((await run.done).code).toBe(0)
    const files = await git(origin, 'log', '--reverse', '--format=', '--name-only', `${before}..master`)
    expect(files.split('\n').filter(Boolean)).toEqual(['one.txt', 'three.txt', 'two.txt'])
    expect(await second.calls()).toContain('gh pr checks')
  })

  test('a fix that joins while a land reads its review holds it before the push', async () => {
    const { second } = await three()
    await second.set('master-runs', MASTER_RED)
    const fix = Bun.spawn(['sleep', HELD])
    sleepers.push(fix)
    const queue = join(locks, 'app.merge.queue')
    const entry = join(queue, `000000000000001-${fix.pid}-0a`)
    await second.set('on-covered', `mkdir -p "${queue}" && printf %s ${fix.pid} > "${entry}"\n`)
    const b = second.start()
    await b.says('no CI run starts until it has landed')
    expect(await git(origin, 'for-each-ref', '--format=%(refname)', `refs/heads/${second.branch}`)).toBe('')
    await second.set('master-runs', MASTER_GREEN)
    await rm(entry)
    expect((await b.done).code).toBe(0)
  })

  test('lands writing the batch at once lose no write', async () => {
    const [queue, heads] = [join(locks, 'app.merge.queue'), join(locks, 'app.merge.heads')]
    await mkdir(queue, { recursive: true })
    const members = ['1', '2', '3'].map((n) => `00000000000000${n}-${n}-0a`)
    const writer = join(dir, 'writer.ts')
    // the pause between the read and the write is where an unheld writer undoes another's
    await writeFile(
      writer,
      `import { lineOf } from '${join(import.meta.dir, '../src/merge-heads.ts')}'
const [queue, heads, entry] = process.argv.slice(2) as [string, string, string]
const line = lineOf({ queue, heads, entry })
line.holdBatch((setBatch) => {
  const now = line.batch() ?? { base: 'master', members: [], suspects: [] }
  Bun.sleepSync(200)
  return setBatch({ ...now, members: [...now.members, { entry, tree: 'a'.repeat(40) }] })
})
`,
    )
    const writers = members.map((entry) => Bun.spawn(['bun', writer, queue, heads, entry]))
    sleepers.push(...writers)
    expect(await Promise.all(writers.map((proc) => proc.exited))).toEqual([0, 0, 0])
    const batch = lineOf({ queue, heads, entry: members[0] as string }).batch()
    expect(batch?.members.map((member) => member.entry).toSorted()).toEqual(members)
  })

  test('a green batch does not go past the fix', async () => {
    const [queue, heads] = [join(locks, 'app.merge.queue'), join(locks, 'app.merge.heads')]
    await mkdir(queue, { recursive: true })
    const [fix, member] = ['000000000000001-1-0a', '001800000000000-2-0a']
    for (const entry of [fix, member]) await writeFile(join(queue, entry), String(process.pid))
    const line = lineOf({ queue, heads, entry: member })
    line.holdBatch((setBatch) =>
      setBatch({
        base: 'master',
        members: [{ entry: member, tree: 'a'.repeat(40) }],
        suspects: [],
        verdict: 'green',
      }),
    )
    expect(line.order([fix])).toEqual([fix])
  })
})
