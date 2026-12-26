import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { type RemoteGrant, SlotBody } from '@software-factory/contract'

/**
 * `vars` and `returns` of a step run off the mini, end to end: `ssh` runs the line in a directory of its own (git push and
 * rsync go through it), and `docker run` runs the step's command in the slot's copy there, with real make.
 */
const CLI = resolve(import.meta.dir, '../bin/factory.ts')

let dir: string
let repo: string
let server: ReturnType<typeof Bun.serve>
let grant: Partial<RemoteGrant>

const executable = (path: string, script: string) => {
  writeFileSync(path, `#!/bin/sh\n${script}\n`)
  chmodSync(path, 0o755)
}

const put = (path: string, content: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true })
  writeFileSync(join(repo, path), content)
}
const read = (path: string) => readFileSync(join(repo, path), 'utf8')
const has = (path: string) => existsSync(join(repo, path))

const GIT_ENV = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
}

const git = (...args: string[]) => {
  const result = Bun.spawnSync(['git', '-C', repo, ...args], { env: { ...process.env, ...GIT_ENV } })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'step-returns-')))
  repo = join(dir, 'repo')
  grant = {}
  for (const sub of ['repo', 'host', 'bin']) mkdirSync(join(dir, sub))
  executable(
    join(dir, 'bin/ssh'),
    `while [ $# -gt 0 ]; do case "$1" in -o) shift 2 ;; -n) shift ;; *) break ;; esac; done
shift
unset STATES OTHER
HOME="${join(dir, 'host')}"; export HOME; cd "$HOME" && exec sh -c "$*"`,
  )
  executable(
    join(dir, 'bin/docker'),
    `[ "$1" = run ] || exit 0
case "$*" in *-install*|*"--entrypoint cat"*) exit 0 ;; esac
while [ $# -gt 0 ] && ! { [ "$1" = sh ] && [ "$2" = -c ]; }; do shift; done
shift 4
cd "$HOME/factory-steps/p/1" && exec "$@"`,
  )
  git('init', '-q')
  put('package.json', '{"packageManager":"bun@1.4.3"}')
  put('.gitignore', 'out/\n')
  put('shots/kept.txt', 'old\n')
  put('shots/gone.txt', 'old\n')
  put('shots/edited.txt', 'old\n')
  // the step's target: `MINI` stands for somebody editing the worktree while the step runs
  put(
    'Makefile',
    [
      '.PHONY: shots',
      'shots:',
      '\tprintf "%s|%s|%s" "$$STATES" "$$(printenv UNSET || echo unset)" "$$(printenv OTHER || echo unset)" > out/vars.txt',
      '\techo new > shots/kept.txt',
      '\techo new > shots/added.txt',
      '\trm shots/gone.txt',
      '\techo step > shots/edited.txt',
      '\techo mine > "$$(cat mini)/shots/edited.txt"',
      '\tln -s kept.txt shots/inner',
      '\tln -s ../package.json shots/outer',
      '\texit $$(cat rc)',
      '',
    ].join('\n'),
  )
  put('out/.keep', '')
  git('add', '-A')
  git('add', '-f', 'out/.keep')
  git('commit', '-qm', 'base')
  put('mini', `${repo}\n`)
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (request.method !== 'PUT') return Response.json({ released: true })
      const body = SlotBody.parse(await request.json())
      const away = body.remote === true && !body.notOn?.length
      return Response.json({
        id: 'c',
        name: body.name,
        granted: true,
        slot: 1,
        leaseMs: 30_000,
        ahead: 0,
        runMs: 60_000,
        why: null,
        host: away ? 'alpha' : 'mini',
        remote: away
          ? {
              target: 'alpha-host',
              repo: 'factory-steps/p.git',
              dir: 'factory-steps/p/1',
              bun: null,
              dockerfile: null,
              carry: [],
              vars: ['STATES', 'UNSET'],
              returns: ['shots', 'out'],
              memoryMib: 1024,
              cores: 2,
              network: false,
              ...grant,
            }
          : null,
      })
    },
  })
})

afterEach(() => {
  void server.stop(true)
  rmSync(dir, { recursive: true, force: true })
})

const slot = async (rc: number) => {
  put('rc', `${rc}\n`)
  const proc = Bun.spawn(['bun', CLI, 'slot', 'run', '--name', 'p shots', '--', 'make', '-s', 'shots'], {
    cwd: repo,
    env: {
      ...GIT_ENV,
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      HOME: join(dir, 'host'),
      FACTORY_URL: `http://127.0.0.1:${server.port}`,
      FACTORY_TOKEN: 'test',
      STATES: `a b's "c" $HOME`,
      OTHER: 'stays',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited])
  return { err, code }
}

describe("a step's vars and returns", () => {
  test('a named variable arrives unchanged; a green run mirrors the directory and keeps what the worktree changed', async () => {
    const { err, code } = await slot(0)
    expect(err).toContain('copied back shots, out')
    expect(code).toBe(0)
    expect(read('out/vars.txt')).toBe(`a b's "c" $HOME|unset|unset`)
    expect(read('shots/kept.txt')).toBe('new\n')
    expect(read('shots/added.txt')).toBe('new\n')
    expect(has('shots/gone.txt')).toBe(false)
    expect(read('shots/edited.txt')).toBe('mine\n')
    expect(err).toContain('kept shots/edited.txt')
    expect(readlinkSync(join(repo, 'shots/inner'))).toBe('kept.txt')
    expect(has('shots/outer')).toBe(false)
  })

  test('installed packages under a returned directory are left alone', async () => {
    put('shots/node_modules/dep/index.js', 'installed\n')
    put('.gitignore', 'out/\nnode_modules/\n')
    // the step writes its own copy on the host, which never comes back
    put(
      'Makefile',
      read('Makefile').replace(
        '\texit $$(cat rc)',
        () => '\techo host > shots/node_modules/dep/index.js\n\texit $$(cat rc)',
      ),
    )
    await slot(0)
    expect(read('shots/node_modules/dep/index.js')).toBe('installed\n')
  })

  test('a red run copies files and deletes none', async () => {
    // the mini's run of the same target is the confirm: it must not run the step's deletions for this to be seen
    executable(join(dir, 'bin/make'), `case "$PWD" in "${repo}") exit 1 ;; esac\nexec ${Bun.which('make')} "$@"`)
    const { code } = await slot(3)
    expect(code).toBe(1)
    expect(read('shots/kept.txt')).toBe('new\n')
    expect(read('shots/added.txt')).toBe('new\n')
    expect(read('shots/gone.txt')).toBe('old\n')
  })

  test('a link among the returned files is not followed out of the worktree', async () => {
    mkdirSync(join(dir, 'elsewhere'))
    // the worktree's `out` becomes a link while the step runs
    put(
      'Makefile',
      read('Makefile').replace(
        '\texit $$(cat rc)',
        // a function: a replacement string would take `$$` as one `$`
        () => `\trm -rf "$$(cat mini)/out" && ln -s ${join(dir, 'elsewhere')} "$$(cat mini)/out"\n\texit 0`,
      ),
    )
    grant = { returns: ['out/vars.txt'] }
    const { err } = await slot(0)
    expect(err).toContain('kept out/vars.txt')
    expect(existsSync(join(dir, 'elsewhere/vars.txt'))).toBe(false)
  })

  test('a host that does not give the files sends the step to the mini, and nothing is copied', async () => {
    executable(join(dir, 'bin/rsync'), 'exit 12')
    executable(join(dir, 'bin/make'), `case "$PWD" in "${repo}") exit 0 ;; esac\nexec ${Bun.which('make')} "$@"`)
    const { err, code } = await slot(0)
    expect(err).toContain('nothing is copied back, it runs on the mini')
    expect(code).toBe(0)
    expect(read('shots/kept.txt')).toBe('old\n')
    expect(has('shots/added.txt')).toBe(false)
  })
})
