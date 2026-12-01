import { randomBytes } from 'node:crypto'
import { appendFile, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { SQL } from 'bun'
import { startTestCluster as startDedicatedCluster, type TestCluster } from './pg.ts'

// Spike S5 prototype, never merged: one cluster per `bun test` run, one database and one role per startTestCluster().
// A file that needs a cluster of its own (settings, extensions, a restart) imports ./pg.ts as before.
// SPIKE_MODE=baseline hands every call to the launcher of pg.ts, so one tree measures both.

export type { TestCluster }

/** Parallel workers are children of the runner; a serial run is the runner. */
const RUNNER_PID = process.env.BUN_TEST_WORKER_ID ? process.ppid : process.pid
const PREFIX = `factory-pg-run-${process.env.SPIKE_TAG ?? 'x'}-`
const ROOT = `/tmp/${PREFIX}${RUNNER_PID}`
const PG_ENV = { ...process.env, LC_ALL: 'C' }
const START_WAIT_MS = 120_000
const ADMIN = 'factory'

interface Ready {
  port: number
  password: string
}

async function binDir(): Promise<string> {
  if (process.env.PG_BIN_DIR) return process.env.PG_BIN_DIR
  const onPath = Bun.which('initdb')
  if (onPath) return join(onPath, '..')
  const majors = await readdir('/usr/lib/postgresql')
  return join('/usr/lib/postgresql', majors.sort((a, b) => Number(b) - Number(a))[0] ?? '', 'bin')
}

async function run(cmd: string[]): Promise<void> {
  const proc = Bun.spawn(cmd, { stdout: 'ignore', stderr: 'pipe', env: PG_ENV })
  const [stderr, code] = await Promise.all([proc.stderr.text(), proc.exited])
  if (code !== 0) throw new Error(`${cmd.join(' ')} exited ${code}: ${stderr}`)
}

function freePort(): number {
  const probe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
  const { port } = probe
  probe.stop(true)
  return port
}

/**
 * A detached shell that outlives the runner: when the runner is gone (exit, bail, kill) it records what is left in the
 * cluster (SPIKE_LOG), stops it and removes the directory.
 */
async function watch(bin: string, port: number): Promise<void> {
  const log = process.env.SPIKE_LOG ?? '/dev/null'
  const left = `SELECT 'db ' || datname FROM pg_database WHERE datname NOT IN ('postgres','template0','template1') UNION ALL SELECT 'role ' || rolname FROM pg_roles WHERE rolname NOT LIKE 'pg\\_%' AND rolname <> '${ADMIN}'`
  const script = `
while kill -0 "$1" 2>/dev/null; do sleep 0.2; done
if [ "$5" != /dev/null ]; then
  rows=$(PGPASSWORD="$(cat "$3/pw")" "$2/psql" -h 127.0.0.1 -p "$4" -U ${ADMIN} -d postgres -Atc "$6") && n=$(printf '%s' "$rows" | grep -c .)
  echo "{\\"kind\\":\\"leftover\\",\\"count\\":\\"\${n:-query-failed}\\",\\"rows\\":\\"$(echo $rows)\\"}" >> "$5"
fi
"$2/pg_ctl" -D "$3/data" -m immediate -w stop >/dev/null 2>&1
rm -rf "$3"
`
  // Both are needed: forked twice, because the runner kills what still descends from it when it ends; in a session of
  // its own (detached), because a test slot past its limit kills the whole process group.
  const fork = 'sh -c "$0" watch "$@" </dev/null >/dev/null 2>&1 &'
  await Bun.spawn(['/bin/sh', '-c', fork, script, String(RUNNER_PID), bin, ROOT, String(port), log, left], {
    env: PG_ENV,
    detached: true,
  }).exited
}

async function startCluster(bin: string): Promise<Ready> {
  const data = join(ROOT, 'data')
  const password = randomBytes(18).toString('hex')
  await writeFile(join(ROOT, 'pw'), password, { mode: 0o600 })
  await run([join(bin, 'initdb'), '-U', ADMIN, '--locale=C', '-E', 'UTF8', '--auth=scram-sha-256', `--pwfile=${join(ROOT, 'pw')}`, '-D', data])
  let port = 0
  for (let attempt = 1; ; attempt++) {
    port = freePort()
    // createrole_self_grant: a file role that creates a role may SET ROLE to it, as the superuser of pg.ts may.
    const options = `-c listen_addresses=127.0.0.1 -c unix_socket_directories=${ROOT} -c fsync=off -c port=${port} -c max_connections=400 -c createrole_self_grant=set,inherit`
    try {
      await run([join(bin, 'pg_ctl'), '-D', data, '-w', '-l', join(ROOT, 'pg.log'), '-o', options, 'start'])
      break
    } catch (error) {
      if (attempt >= 3) throw error
    }
  }
  await watch(bin, port)
  const admin = new SQL(`postgres://${ADMIN}:${password}@127.0.0.1:${port}/postgres`, { max: 1 })
  // a file's role reaches its own database only
  await admin`REVOKE CONNECT ON DATABASE postgres FROM PUBLIC`
  await admin`REVOKE CONNECT ON DATABASE template1 FROM PUBLIC`
  await admin.close()
  return { port, password }
}

/** Runs of this tag that died together with their watcher. */
async function sweepDeadRuns(bin: string): Promise<void> {
  for (const name of await readdir('/tmp')) {
    if (!name.startsWith(PREFIX)) continue
    const pid = Number(name.slice(PREFIX.length))
    try {
      process.kill(pid, 0)
    } catch {
      await run([join(bin, 'pg_ctl'), '-D', join('/tmp', name, 'data'), '-m', 'immediate', '-w', 'stop']).catch(() => {})
      await rm(join('/tmp', name), { recursive: true, force: true })
    }
  }
}

/** The first worker to make ROOT starts the cluster; the others wait for ready.json. */
async function sharedCluster(bin: string): Promise<Ready> {
  // a new Bun.file each time: one object remembers that the file was absent
  const ready = () => Bun.file(join(ROOT, 'ready.json'))
  const failed = () => Bun.file(join(ROOT, 'failed'))
  let first = true
  try {
    await mkdir(ROOT, { mode: 0o700 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    first = false
  }
  if (first) {
    try {
      await sweepDeadRuns(bin)
      const value = await startCluster(bin)
      await writeFile(join(ROOT, 'ready.tmp'), JSON.stringify(value), { mode: 0o600 })
      await rename(join(ROOT, 'ready.tmp'), join(ROOT, 'ready.json'))
      return value
    } catch (error) {
      await writeFile(join(ROOT, 'failed'), String(error))
      await run([join(bin, 'pg_ctl'), '-D', join(ROOT, 'data'), '-m', 'immediate', '-w', 'stop']).catch(() => {})
      throw error
    }
  }
  const deadline = Date.now() + START_WAIT_MS
  while (Date.now() < deadline) {
    if (await ready().exists()) return (await ready().json()) as Ready
    if (await failed().exists()) throw new Error(`the shared cluster did not start: ${await failed().text()}`)
    await Bun.sleep(25)
  }
  throw new Error(`no shared cluster in ${ROOT} after ${START_WAIT_MS} ms`)
}

/** SPIKE_LEAK=1: every database gets a marker row; each must hold its own only and reach no other database. */
async function leakCheck(phase: 'start' | 'stop', name: string, sql: SQL, admin: SQL, ready: Ready, password: string) {
  const violations: string[] = []
  if (phase === 'start') {
    // SPIKE_CONTROL=1 shares one table between all files, so the check must report it.
    const before = await sql`SELECT to_regclass('public.spike_marker') IS NOT NULL AS present`
    if (before[0]?.present && !process.env.SPIKE_CONTROL) violations.push('a marker table exists before this file wrote one')
    await sql`CREATE TABLE IF NOT EXISTS public.spike_marker (owner text)`
    await sql`INSERT INTO public.spike_marker VALUES (${name})`
  }
  const rows = await sql`SELECT owner FROM public.spike_marker`.catch(() => null)
  // a test that drops the schema public takes the marker with it; absent is not foreign
  for (const row of rows ?? []) if (row.owner !== name) violations.push(`saw the marker of ${row.owner}`)
  const others = await admin`SELECT datname FROM pg_database WHERE datname <> ${name} AND datallowconn`
  let refused = 0
  for (const { datname } of others) {
    const probe = new SQL(`postgres://${name}:${password}@127.0.0.1:${ready.port}/${datname}`, { max: 1 })
    try {
      await probe`SELECT 1`
      violations.push(`connected to ${datname}`)
    } catch (error) {
      if (String(error).includes('permission denied for database')) refused++
      else if (!/does not exist|not currently accepting connections/.test(String(error))) violations.push(`${datname}: ${error}`)
    } finally {
      await probe.close().catch(() => {})
    }
  }
  await appendFile(
    process.env.SPIKE_LOG ?? '/dev/null',
    `${JSON.stringify({ kind: 'check', phase, name, file: Bun.main, refused, violations })}\n`,
  )
}

async function startSharedDatabase(): Promise<TestCluster> {
  const bin = await binDir()
  const ready = await sharedCluster(bin)
  const admin = new SQL(`postgres://${ADMIN}:${ready.password}@127.0.0.1:${ready.port}/postgres`, { max: 1 })
  const control = Boolean(process.env.SPIKE_CONTROL)
  const name = `f_${randomBytes(8).toString('hex')}`
  const password = randomBytes(18).toString('hex')
  await admin.unsafe(`CREATE ROLE ${name} LOGIN CREATEROLE PASSWORD '${password}'`)
  // closed to connections until PUBLIC has lost CONNECT: another file's role may try in between
  await admin.unsafe(`CREATE DATABASE ${name} OWNER ${name} ALLOW_CONNECTIONS false`)
  await admin.unsafe(`REVOKE CONNECT ON DATABASE ${name} FROM PUBLIC`)
  await admin.unsafe(`ALTER DATABASE ${name} ALLOW_CONNECTIONS true`)
  const url = control
    ? `postgres://${ADMIN}:${ready.password}@127.0.0.1:${ready.port}/postgres`
    : `postgres://${name}:${password}@127.0.0.1:${ready.port}/${name}`
  const sql = new SQL(url, { max: 4 })
  if (process.env.SPIKE_LEAK) await leakCheck('start', name, sql, admin, ready, password)
  return {
    url,
    sql,
    stop: async () => {
      if (process.env.SPIKE_LEAK) await leakCheck('stop', name, sql, admin, ready, password)
      await sql.close()
      await admin.unsafe(`DROP DATABASE ${name} WITH (FORCE)`)
      // roles are cluster-wide: drop the ones this file created and left (a test that failed before its own DROP ROLE)
      const made = await admin`
        SELECT r.rolname FROM pg_auth_members m
        JOIN pg_roles r ON r.oid = m.roleid JOIN pg_roles c ON c.oid = m.member
        WHERE c.rolname = ${name} AND m.admin_option`
      for (const { rolname } of made) await admin.unsafe(`DROP ROLE "${rolname}"`)
      await admin.unsafe(`DROP ROLE ${name}`)
      await admin.close()
    },
  }
}

export async function startTestCluster(): Promise<TestCluster> {
  return process.env.SPIKE_MODE === 'baseline' ? startDedicatedCluster() : startSharedDatabase()
}
