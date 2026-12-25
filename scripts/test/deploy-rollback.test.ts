import { describe, expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DEPLOY = join(import.meta.dir, '..', 'deploy.sh')
const LABEL = 'com.jkrumm.software-factory'
const sha = (n: number): string => n.toString(16).padStart(40, '0')
const PREV = sha(1)
const FAILED = sha(2)

/**
 * Sources deploy.sh (which runs nothing then) and replaces what reaches launchd, the network or the host with stubs that
 * record into the sandbox: stop_service, start_service, wait_healthy (answers only for the shas in `healthy`), tail_logs, mark_up.
 * launchctl is a stub too; a call of it is recorded, and the sandbox fails the test. PLIST is set after sourcing, as it is
 * computed from HOME there.
 */
async function shell(body: string, dir: string, healthy: string): Promise<{ code: number; out: string; err: string }> {
  const script = `
    source "${DEPLOY}"
    PLIST="${dir}/launch/${LABEL}.plist"
    launchctl() { echo "$*" >> "${dir}/launchctl.calls"; return 1; }
    stop_service() { echo "$1" >> "${dir}/stops"; }
    start_service() { RENDERED_SHA="$2"; echo "$2" >> "${dir}/starts"; }
    wait_healthy() { [[ " ${healthy} " == *" $1 "* ]]; }
    tail_logs() { :; }
    mark_up() { echo up >> "${dir}/up"; }
    ${body}`
  const proc = Bun.spawn(['bash', '-c', script], {
    env: {
      ...process.env,
      HOME: join(dir, 'home'),
      FACTORY_ROOT: join(dir, 'root'),
      RESTART_ATTEMPTS: '2',
      RESTART_PAUSE_SECS: '0',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, out: out.trim(), err }
}

const plistOf = (dir: string): string => join(dir, 'launch', `${LABEL}.plist`)

/** The lines a stub recorded in the sandbox (none when it never ran). */
async function lines(dir: string, name: string): Promise<string[]> {
  return readFile(join(dir, name), 'utf8').then(
    (text) => text.trim().split('\n'),
    () => [],
  )
}

/** A release with its plist template: roll_back reads the template to decide whether the release can start. */
async function release(dir: string, s: string): Promise<void> {
  const deploy = join(dir, 'root', 'releases', s, 'deploy')
  await mkdir(deploy, { recursive: true })
  await writeFile(join(deploy, `${LABEL}.plist.template`), '<plist/>\n')
}

/** Runs one case in a fresh sandbox (HOME, FACTORY_ROOT, the LaunchAgent) and removes it after; a launchctl call fails it. */
function sandboxed(run: (dir: string) => Promise<void>): () => Promise<void> {
  return async () => {
    const dir = await mkdtemp(join(tmpdir(), 'deploy-rollback-'))
    try {
      await mkdir(join(dir, 'launch'), { recursive: true })
      await mkdir(join(dir, 'root', 'releases'), { recursive: true })
      await run(dir)
      expect(await lines(dir, 'launchctl.calls')).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
}

describe('roll_back', () => {
  test(
    'the previous release is started again and marked up when it answers',
    sandboxed(async (dir) => {
      await release(dir, PREV)
      const { code, err } = await shell(`roll_back ${FAILED} ${PREV} 5 ${PREV}; exit $?`, dir, PREV)
      expect(code).toBe(0)
      expect(err).toContain(`rollback OK: ${PREV.slice(0, 12)} is healthy again`)
      expect(await lines(dir, 'starts')).toEqual([PREV])
      expect(await lines(dir, 'stops')).toEqual(['5'])
      expect(await lines(dir, 'up')).toEqual(['up'])
    }),
  )

  test(
    'a previous release that never answers is stopped and its plist removed',
    sandboxed(async (dir) => {
      await release(dir, PREV)
      await writeFile(plistOf(dir), 'plist')
      const { err } = await shell(`roll_back ${FAILED} ${PREV} 5 ${PREV}`, dir, '')
      expect(err).toContain('ROLLBACK FAILED')
      expect(existsSync(plistOf(dir))).toBe(false)
      // the failed release's stop, the one between the two attempts, and the last one
      expect(await lines(dir, 'stops')).toEqual(['5', '5', '5'])
      expect(await lines(dir, 'up')).toEqual([])
    }),
  )

  test(
    'a previous release whose start fails before it writes the plist still loses the failed plist',
    sandboxed(async (dir) => {
      await release(dir, PREV)
      await writeFile(plistOf(dir), 'plist')
      const body = `start_service() { return 1; }; RENDERED_SHA=${FAILED}; roll_back ${FAILED} ${PREV} 5 ${PREV}`
      const { err } = await shell(body, dir, '')
      expect(err).toContain('ROLLBACK FAILED')
      expect(existsSync(plistOf(dir))).toBe(false)
    }),
  )

  test(
    'with no earlier release the failed plist goes and nothing is started',
    sandboxed(async (dir) => {
      await writeFile(plistOf(dir), 'plist')
      const { code, err } = await shell(`RENDERED_SHA=${FAILED}; roll_back ${FAILED} "" 5 ""; exit $?`, dir, '')
      expect(code).toBe(0)
      expect(err).toContain('no previous release (first deploy)')
      expect(existsSync(plistOf(dir))).toBe(false)
      expect(await lines(dir, 'starts')).toEqual([])
    }),
  )

  test(
    'a redeploy of the live commit is started again and its plist kept',
    sandboxed(async (dir) => {
      await writeFile(plistOf(dir), 'plist')
      const { err } = await shell(`RENDERED_SHA=${FAILED}; roll_back ${FAILED} "" 5 ${FAILED}`, dir, FAILED)
      expect(err).toContain('is up again. deployed-sha unchanged')
      expect(await lines(dir, 'starts')).toEqual([FAILED])
      expect(await lines(dir, 'up')).toEqual(['up'])
      expect(existsSync(plistOf(dir))).toBe(true)
    }),
  )

  test(
    'a redeploy of the live commit that does not answer is reported and its plist kept',
    sandboxed(async (dir) => {
      await writeFile(plistOf(dir), 'plist')
      const { err } = await shell(`RENDERED_SHA=${FAILED}; roll_back ${FAILED} "" 5 ${FAILED}`, dir, '')
      expect(err).toContain('is still not healthy. deployed-sha unchanged')
      expect(await lines(dir, 'up')).toEqual([])
      expect(existsSync(plistOf(dir))).toBe(true)
    }),
  )
})

describe('wait_healthy', () => {
  test(
    'ends by the clock against a server that accepts and never answers',
    sandboxed(async (dir) => {
      const silent = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
      try {
        const body = `unset -f wait_healthy; source "${DEPLOY}"; HEALTH_URL=http://127.0.0.1:${silent.port}/health; HEALTH_WAIT_SECS=3; wait_healthy ${PREV}`
        const started = performance.now()
        const { code, err } = await shell(body, dir, '')
        const seconds = (performance.now() - started) / 1000
        expect(code).toBe(1)
        expect(err).toContain('not healthy at')
        // the limit, one round (curl's 2 s and the 0.2 s pause) and the clock's whole second; counted rounds took over 30 s
        expect(seconds).toBeLessThan(3 + 2.2 + 1 + 1)
      } finally {
        silent.stop(true)
      }
    }),
    20_000,
  )
})

describe('prune_releases', () => {
  test(
    'keeps the newest releases and the named one, removes the rest, leaves an unfinished build alone',
    sandboxed(async (dir) => {
      const releases = join(dir, 'root', 'releases')
      const now = Date.now()
      for (const n of [1, 2, 3, 4, 5]) {
        await mkdir(join(releases, sha(n)))
        await writeFile(join(releases, sha(n), '.complete'), '')
        await utimes(join(releases, sha(n)), new Date(now - n * 60_000), new Date(now - n * 60_000))
      }
      await mkdir(join(releases, sha(6)))
      await utimes(join(releases, sha(6)), new Date(now - 10 * 60_000), new Date(now - 10 * 60_000))

      const { code, out } = await shell(`prune_releases ${sha(5)}; exit $?`, dir, '')
      expect(code).toBe(0)
      expect(out).toContain(`pruning release ${sha(4).slice(0, 12)}`)
      expect((await readdir(releases)).sort()).toEqual([sha(1), sha(2), sha(3), sha(5), sha(6)].sort())
    }),
  )
})
