// scans: apps/cli/src/box
import { afterEach, describe, expect, test } from 'bun:test'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { type AgentOptions, startAgent } from '../../src/box/agent.ts'
import { boxClient, type BoxContent, BoxPipeCut, BoxRefused } from '../../src/box/client.ts'
import { CONNECT } from '../../src/box/host.ts'
import { collector, connectTo, sh, type TestBox, testBox, until } from './support.ts'

const LIMIT = 60_000
const boxes: TestBox[] = []
const box = async (files: Record<string, string>, options?: Partial<AgentOptions>): Promise<TestBox> => {
  const made = await testBox(files, options)
  boxes.push(made)
  return made
}
afterEach(async () => {
  for (const made of boxes.splice(0)) await made.end()
})

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const quiet = (): void => {}
const run = (id: string, script: string) => ({ id, command: sh(script), env: {}, limitMs: LIMIT })

describe('a run', () => {
  test('says which files it made, changed and removed, with their content before it', async () => {
    const it = await box({
      '.gitignore': 'dist/\n*.log\n',
      'kept.txt': 'kept',
      'edit me.txt': 'old',
      'gone/away.txt': 'bye',
      'run.sh': 'true',
    })
    const blobs = { edit: it.git('hash-object', 'edit me.txt'), gone: it.git('hash-object', 'gone/away.txt') }
    const { client } = await it.connect()
    const end = await client.run(
      run(
        'one',
        "echo new > new.txt; echo changed > 'edit me.txt'; rm -r gone; touch kept.txt; chmod +x run.sh; mkdir dist node_modules; echo x > dist/out.js; echo x > node_modules/x.js",
      ),
      quiet,
    )
    expect(end).toMatchObject({ end: 'passed', exitCode: 0, reason: null })
    expect(end.files).toEqual([
      { path: 'dist/out.js', change: 'new', ignored: true, before: null },
      { path: 'edit me.txt', change: 'changed', ignored: false, before: { mode: '100644', sha: blobs.edit } },
      { path: 'gone/away.txt', change: 'removed', ignored: false, before: { mode: '100644', sha: blobs.gone } },
      { path: 'new.txt', change: 'new', ignored: false, before: null },
      {
        path: 'run.sh',
        change: 'changed',
        ignored: false,
        before: { mode: '100644', sha: it.git('rev-parse', ':run.sh') },
      },
    ])
    // the next run is measured from what this one left
    const second = await client.run(run('two', 'echo again > new.txt'), quiet)
    expect(second.files).toEqual([
      {
        path: 'new.txt',
        change: 'changed',
        ignored: false,
        before: { mode: '100644', sha: '3e757656cf36eca53338e520d134963a44f793f8' },
      },
    ])
  })

  test('a worktree that cannot be read afterwards is "not known", never "nothing changed"', async () => {
    const it = await box({ 'a/b.txt': 'b' })
    const { client } = await it.connect()
    const end = await client.run(run('one', 'chmod 000 a'), quiet)
    await Bun.$`chmod 755 ${join(it.root, 'a')}`
    expect(end).toMatchObject({ end: 'passed', files: null })
    expect(end.message).toContain('not known')
    expect((await client.status()).tree).toBeNull()
    await expect(client.run(run('two', 'true'), quiet)).rejects.toMatchObject({ code: 'wrong_tree' })
  })

  test('gives its output by stream, its environment, its directory and what it cost', async () => {
    const it = await box({ 'sub/file': 'x' })
    const { client } = await it.connect()
    const out = collector()
    const end = await client.run(
      { ...run('one', 'echo "$WORD"; pwd; echo bad >&2; exit 3'), cwd: 'sub', env: { WORD: 'hello' } },
      out.onOutput,
    )
    expect(out.text('stdout')).toBe(`hello\n${join(it.root, 'sub')}\n`)
    expect(out.text('stderr')).toBe('bad\n')
    expect(end).toMatchObject({ end: 'failed', exitCode: 3, outputBytes: out.next(), outputCut: false, files: [] })
    expect(end.cpuSeconds).toBeGreaterThanOrEqual(0)
    expect(end.peakRssMib).toBeGreaterThan(0)
  })

  test('a failing test is failed; a command that cannot start is infra', async () => {
    const it = await box({
      'red.test.ts': "import { expect, test } from 'bun:test'\ntest('red', () => expect(1).toBe(2))\n",
    })
    const { client } = await it.connect()
    const red = await client.run(
      { id: 'red', command: [process.execPath, 'test', './red.test.ts'], env: {}, limitMs: LIMIT },
      quiet,
    )
    expect(red).toMatchObject({ end: 'failed', reason: null, exitCode: 1 })
    const none = await client.run({ id: 'none', command: ['no-such-tool'], env: {}, limitMs: LIMIT }, quiet)
    expect(none).toMatchObject({ end: 'infra', reason: 'not_started', exitCode: null, files: [] })
    const inShell = await client.run(run('shell', 'no-such-tool'), quiet)
    expect(inShell).toMatchObject({ end: 'infra', reason: 'not_started', exitCode: 127 })
  })

  test('a red with a process killed at the memory ceiling is infra', async () => {
    const cgroup = mkdtempSync(join(tmpdir(), 'cgroup-'))
    writeFileSync(join(cgroup, 'memory.events'), 'oom 0\noom_kill 0\n')
    writeFileSync(join(cgroup, 'memory.stat'), `anon ${300 * 1024 * 1024}\n`)
    writeFileSync(join(cgroup, 'cpu.stat'), 'usage_usec 1000000\n')
    const it = await box({}, { cgroup })
    const { client } = await it.connect()
    const script = `echo 'usage_usec 3500000' > ${cgroup}/cpu.stat; echo 'oom_kill 1' > ${cgroup}/memory.events; exit 2`
    const end = await client.run(run('one', script), quiet)
    expect(end).toMatchObject({ end: 'infra', reason: 'memory', exitCode: 2, cpuSeconds: 2.5, peakRssMib: 300 })
  })

  test('past its time limit it is failed, and its processes are gone', async () => {
    const it = await box({})
    const { client } = await it.connect()
    const out = collector()
    const end = await client.run({ ...run('one', 'echo $$; sleep 300'), limitMs: 200 }, out.onOutput)
    expect(end).toMatchObject({ end: 'failed', reason: 'limit', exitCode: 143 })
    expect(alive(Number(out.text()))).toBe(false)
  })

  test('its output is kept up to the ceiling, and the end says it was cut', async () => {
    const it = await box({}, { maxOutputBytes: 1000 })
    const { client } = await it.connect()
    const out = collector()
    const end = await client.run(run('one', 'head -c 5000 /dev/zero'), out.onOutput)
    expect(end).toMatchObject({ end: 'passed', outputBytes: 1000, outputCut: true })
    expect(out.next()).toBe(1000)
  })

  test('a second one is refused while the first goes on', async () => {
    const it = await box({})
    const { client } = await it.connect()
    const first = client.run(run('one', 'sleep 300'), quiet)
    const second = client.run(run('two', 'true'), quiet)
    await expect(second).rejects.toBeInstanceOf(BoxRefused)
    await expect(second).rejects.toMatchObject({ code: 'busy' })
    expect((await client.status()).run?.id).toBe('one')
    await client.cancel('one')
    expect((await first).end).toBe('lost')
  })
})

describe('a run outlives its connection', () => {
  test('cut in the middle and attached again, the whole output is there once', async () => {
    const it = await box({})
    const { client, cut } = await it.connect()
    const out = collector()
    const script =
      'i=0; while [ $i -lt 40 ]; do echo "line $i"; i=$((i+1)); [ $i -eq 20 ] && while [ ! -e go ]; do sleep 0.02; done; done; exit 0'
    const first = client.run(run('one', script), out.onOutput)
    await until(() => out.text().includes('line 3\n'))
    cut()
    await expect(first).rejects.toBeInstanceOf(BoxPipeCut)
    writeFileSync(join(it.root, 'go'), '')
    const again = await it.connect()
    const end = await again.client.attach({ id: 'one', offset: out.next() }, out.onOutput)
    expect(end).toMatchObject({ end: 'passed', outputBytes: out.next() })
    expect(out.text()).toBe(Array.from({ length: 40 }, (_, i) => `line ${i}\n`).join(''))
  })

  test('a large output arrives whole at a client that attaches late', async () => {
    const it = await box({})
    const { client } = await it.connect()
    const script =
      'i=0; while [ $i -lt 30 ]; do head -c 100000 /dev/zero; i=$((i+1)); done; while [ ! -e go ]; do sleep 0.02; done; echo end'
    const seen = collector()
    const first = client.run(run('one', script), seen.onOutput)
    await until(() => seen.next() === 3_000_000)
    // attached while the run is still going: it waits for the end of the run
    const out = collector()
    const late = (await it.connect()).client.attach({ id: 'one', offset: 5 }, out.onOutput)
    await until(() => out.next() === 3_000_000)
    writeFileSync(join(it.root, 'go'), '')
    expect(await late).toMatchObject({ end: 'passed', outputBytes: 3_000_004 })
    expect(await first).toEqual(await late)
    expect(out.text()).toHaveLength(3_000_004 - 5)
    expect(out.text().endsWith('end\n')).toBe(true)
  })

  // found by their environment, which only /proc shows: one box's cancel must end no process of another's run
  test.skipIf(!existsSync('/proc/self/environ'))('a run of the same id in another box is left alone', async () => {
    const mine = await box({})
    const other = await box({})
    const out = collector()
    const kept = (await other.connect()).client.run(
      run('one', 'echo up; while [ ! -e go ]; do sleep 0.02; done'),
      out.onOutput,
    )
    await until(() => out.text() === 'up\n')
    const { client } = await mine.connect()
    const cancelled = client.run(run('one', 'sleep 300'), quiet)
    await client.cancel('one')
    await cancelled
    writeFileSync(join(other.root, 'go'), '')
    expect(await kept).toMatchObject({ end: 'passed' })
  })

  test('a repeated id runs nothing twice and gives the first result', async () => {
    const it = await box({})
    const { client } = await it.connect()
    const script = 'echo ran >> count; echo out; exit 4'
    const first = client.run(run('one', script), quiet)
    const both = await (await it.connect()).client.run(run('one', script), quiet)
    const out = collector()
    const third = await client.run(run('one', script), out.onOutput)
    expect(both).toEqual(await first)
    expect(third).toEqual(both)
    expect(out.text()).toBe('out\n')
    expect(readFileSync(join(it.root, 'count'), 'utf8')).toBe('ran\n')
  })

  test('a new agent knows the ended runs, and one that was under way is lost, never run again', async () => {
    const it = await box({})
    const { client } = await it.connect()
    const ended = await client.run(run('done', 'echo out; exit 4'), quiet)
    await it.agent.close()
    mkdirSync(join(it.options.state, 'runs', 'under-way'))
    const second = await startAgent(it.options)
    const again = (await connectTo(it.options.socket)).client
    const out = collector()
    expect(await again.run(run('done', 'echo twice'), out.onOutput)).toEqual(ended)
    expect(out.text()).toBe('out\n')
    expect(await again.run(run('under-way', 'touch ran'), quiet)).toMatchObject({ end: 'lost', reason: 'agent_gone' })
    expect(existsSync(join(it.root, 'ran'))).toBe(false)
    await expect(again.attach({ id: 'never', offset: 0 }, quiet)).rejects.toMatchObject({ code: 'unknown_run' })
    await second.close()
  })
})

test('an agent that starts on what an earlier run left has no known tree', async () => {
  const it = await box({ 'b.txt': 'b', '.gitignore': '*.log\n' })
  const { client } = await it.connect()
  await client.run(run('one', 'echo x > x.log; mkdir node_modules; touch node_modules/x'), quiet)
  const treeOfNew = async (): Promise<string | null> => {
    const agent = await startAgent({ ...it.options, socket: `${it.options.socket}2` })
    const { tree } = await (await connectTo(`${it.options.socket}2`)).client.status()
    await agent.close()
    return tree
  }
  expect(await treeOfNew()).toBe(it.git('write-tree'))
  await client.run(run('two', 'echo run > b.txt'), quiet)
  expect(await treeOfNew()).toBeNull()
  it.write('b.txt', 'b')
  it.write('new.txt', 'new')
  expect(await treeOfNew()).toBeNull()
})

describe('cancel', () => {
  test('leaves no child process, one that ignores TERM included', async () => {
    const it = await box({})
    const { client } = await it.connect()
    const out = collector()
    const script = 'sh -c \'trap "" TERM; echo $$; while :; do sleep 0.05; done\' & sleep 300 & echo $!; echo $$; wait'
    const running = client.run(run('one', script), out.onOutput)
    await until(() => out.text().split('\n').length > 3)
    const pids = out.text().trim().split('\n').map(Number)
    expect(pids.map(alive)).toEqual([true, true, true])
    const end = await client.cancel('one')
    expect(end).toMatchObject({ end: 'lost', reason: 'cancelled' })
    expect(await running).toEqual(end)
    expect(pids.map(alive)).toEqual([false, false, false])
  })

  test('a process left behind by a command that ended is ended too', async () => {
    const it = await box({})
    const { client } = await it.connect()
    const out = collector()
    const end = await client.run(run('one', 'sleep 300 & echo $!'), out.onOutput)
    expect(end.end).toBe('passed')
    expect(alive(Number(out.text()))).toBe(false)
  })

  // found by its environment, which only /proc shows
  test.skipIf(!existsSync('/proc/self/environ'))('a process in a session of its own is ended too', async () => {
    const it = await box({})
    const { client } = await it.connect()
    const out = collector()
    // the command ends only once the new session has said its pid; nothing execs after that, so the mark stays readable
    const script =
      "setsid sh -c 'echo $$; : > up; while :; do sleep 0.05; done' & while [ ! -e up ]; do sleep 0.02; done"
    await client.run(run('one', script), out.onOutput)
    const pid = Number(out.text())
    expect(pid).toBeGreaterThan(0)
    // a killed process is unmarked before it is gone: signal 0 finds it until it has exited and been reaped
    await until(() => !alive(pid))
  })
})

describe('apply', () => {
  const text = (path: string, content: string, mode: BoxContent['mode'] = '100644'): BoxContent => ({
    path,
    mode,
    content: Buffer.from(content),
  })
  /** The tree the worktree would be with these changes, by git itself, in an index of its own. */
  const treeWith = (it: TestBox, files: BoxContent[], deleted: string[]): string => {
    const env = { ...process.env, GIT_INDEX_FILE: join(it.options.state, 'expected-index') }
    const git = (args: string[], stdin = ''): string => {
      const done = Bun.spawnSync(['git', '-C', it.root, ...args], { env, stdin: Buffer.from(stdin) })
      if (done.exitCode !== 0) throw new Error(done.stderr.toString())
      return done.stdout.toString().trim()
    }
    git(['read-tree', it.git('write-tree')])
    for (const path of deleted) git(['update-index', '--force-remove', path])
    for (const { path, mode, content } of files) {
      const sha = git(['hash-object', '-w', '--stdin'], Buffer.from(content).toString())
      git(['update-index', '--add', '--replace', '--cacheinfo', `${mode},${sha},${path}`])
    }
    return git(['write-tree'])
  }

  test('writes, replaces and removes files, and the box holds the named tree', async () => {
    const it = await box({ 'a.txt': 'a', 'dir/one.txt': '1', 'was-file': 'f', '.gitignore': 'carried\n' })
    const { client } = await it.connect()
    const base = (await client.status()).tree ?? ''
    expect(base).toBe(it.git('write-tree'))
    const files = [
      text('a.txt', 'A'),
      text('bin/run', '#!/bin/sh\n', '100755'),
      text('link', 'a.txt', '120000'),
      text('dir', 'now a file'),
      text('was-file/inside', 'x'),
      text('carried', 'ignored, but in the tree'),
    ]
    const deleted = ['dir/one.txt', 'was-file']
    const tree = treeWith(it, files, deleted)
    await client.apply({ base, tree, files, deleted })
    expect(await client.status()).toMatchObject({ tree, changed: [], run: null })
    expect(readFileSync(join(it.root, 'a.txt'), 'utf8')).toBe('A')
    expect(lstatSync(join(it.root, 'bin/run')).mode & 0o777).toBe(0o755)
    expect(readlinkSync(join(it.root, 'link'))).toBe('a.txt')
    expect(readFileSync(join(it.root, 'dir'), 'utf8')).toBe('now a file')
    expect(it.git('status', '--porcelain').includes(' M')).toBe(false)
    // what was applied is no change of the run after it; a carried file is the tree's, so not ignored
    const end = await client.run(run('one', 'echo more >> carried'), quiet)
    expect(end.files).toMatchObject([{ path: 'carried', change: 'changed', ignored: false }])
  })

  test('refuses another base, a file a run changed and nobody names, and a tree it does not come out at', async () => {
    const it = await box({ 'a.txt': 'a', 'b.txt': 'b', '.gitignore': '*.log\n' })
    const { client } = await it.connect()
    const base = (await client.status()).tree ?? ''
    const files = [text('a.txt', 'A')]
    const tree = treeWith(it, files, [])
    await expect(client.apply({ base: tree, tree, files, deleted: [] })).rejects.toMatchObject({ code: 'wrong_base' })
    await client.run(run('one', 'echo run > b.txt; echo run > new.txt; echo x > x.log'), quiet)
    const { changed } = await client.status()
    expect(changed.map(({ path }) => path)).toEqual(['b.txt', 'new.txt', 'x.log'])
    await expect(client.apply({ base, tree, files, deleted: [] })).rejects.toMatchObject({ code: 'uncovered' })
    await client.apply({ base, tree, files: [...files, text('b.txt', 'b')], deleted: ['new.txt'] })
    expect(readFileSync(join(it.root, 'b.txt'), 'utf8')).toBe('b')
    expect(existsSync(join(it.root, 'new.txt'))).toBe(false)
    const wrong = client.apply({ base: tree, tree: base, files: [text('a.txt', 'other')], deleted: [] })
    await expect(wrong).rejects.toMatchObject({ code: 'wrong_tree' })
    expect((await client.status()).tree).toBeNull()
  })

  test('never writes or removes through a link out of the worktree', async () => {
    const it = await box({ 'a.txt': 'a' })
    const outside = join(it.options.state, 'outside')
    mkdirSync(outside)
    writeFileSync(join(outside, 'file'), 'out')
    writeFileSync(join(outside, 'other'), 'out')
    const { client } = await it.connect()
    const base = (await client.status()).tree ?? ''
    await client.run(run('one', `ln -s ${outside} dir`), quiet)
    const files = [text('dir/file', 'new')]
    const tree = treeWith(it, files, [])
    // the link itself is what the run made; the file goes where it stood
    await client.apply({ base, tree, files, deleted: ['dir/other', 'dir'] })
    expect(readFileSync(join(outside, 'file'), 'utf8')).toBe('out')
    expect(existsSync(join(outside, 'other'))).toBe(true)
    expect(readFileSync(join(it.root, 'dir/file'), 'utf8')).toBe('new')
    for (const path of ['../x', '/x', 'a/../../x', '.git/config', 'a/.GIT/x'])
      await expect(client.apply({ base: tree, tree, files: [text(path, 'x')], deleted: [] })).rejects.toMatchObject({
        code: 'bad_call',
      })
  })
})

test('bundled into one file, it serves as a process of its own and the pipe of `host.ts` goes into it', async () => {
  const it = await box({ 'a.txt': 'a' })
  const built = await Bun.build({ entrypoints: [resolve(import.meta.dir, '../../src/box/agent.ts')], target: 'bun' })
  const agentFile = join(it.options.state, 'agent.js')
  await Bun.write(agentFile, await (built.outputs[0] as Blob).text())
  const socket = `${it.options.socket}2`
  const serve = Bun.spawn([process.execPath, agentFile, 'serve', it.root, join(it.options.state, 'own'), socket], {
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  await until(() => existsSync(socket))
  const pipe = Bun.spawn([process.execPath, '-e', CONNECT, socket], { stdin: 'pipe', stdout: 'pipe' })
  const client = boxClient({
    chunks: pipe.stdout,
    write: async (bytes) => {
      await pipe.stdin.write(bytes)
      await pipe.stdin.flush()
    },
    close: () => pipe.kill(),
  })
  const out = collector()
  expect(await client.run(run('one', 'cat a.txt'), out.onOutput)).toMatchObject({ end: 'passed' })
  expect(out.text()).toBe('a')
  client.close()
  serve.kill()
  expect(await serve.exited).toBe(0)
})
