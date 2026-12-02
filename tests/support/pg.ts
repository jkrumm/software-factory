import { randomBytes } from 'node:crypto'
import { mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { SQL } from 'bun'

/** What every cluster of one caller starts with, applied once to a started cluster: the key names it (a changed key is a new template). */
export interface TemplatePrepare {
  key: string
  apply(sql: SQL): Promise<void>
}

interface Template {
  data: string
  password: string
}

/** A private Postgres cluster for one test file: nothing it does touches a real database. */
export interface TestCluster {
  /** `DATABASE_URL` for a server process: loopback TCP, a random port and a random password */
  url: string
  /** a client of the cluster's `postgres` database, for assertions */
  sql: SQL
  stop(): Promise<void>
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address ? address.port : 0
      probe.close(() => resolve(port))
    })
  })
}

/**
 * Pinned locale for the cluster's processes: without LANG/LC_* (a launchd-started host) macOS Postgres picks the system
 * locale and its postmaster turns multithreaded at start (FATAL, "set LC_ALL to a valid locale").
 */
const PG_ENV = { ...process.env, LC_ALL: 'C' }

async function run(cmd: string[]): Promise<void> {
  const proc = Bun.spawn(cmd, { stdout: 'ignore', stderr: 'pipe', env: PG_ENV })
  const [stderr, code] = await Promise.all([proc.stderr.text(), proc.exited])
  if (code !== 0) throw new Error(`${cmd.join(' ')} exited ${code}: ${stderr}`)
}

/**
 * The directory holding `initdb` and `pg_ctl`: `PG_BIN_DIR`, else PATH (Homebrew), else the newest
 * /usr/lib/postgresql/<major>/bin (GitHub's Ubuntu runners ship the packages off PATH).
 */
async function pgBinDir(): Promise<string> {
  if (process.env.PG_BIN_DIR) return process.env.PG_BIN_DIR
  const onPath = Bun.which('initdb')
  if (onPath) return join(onPath, '..')
  const majors = await readdir('/usr/lib/postgresql').catch(() => [] as string[])
  const newest = majors.sort((a, b) => Number(b) - Number(a))[0]
  if (!newest) throw new Error('no PostgreSQL binaries: put initdb on PATH or set PG_BIN_DIR')
  return join('/usr/lib/postgresql', newest, 'bin')
}

const CLUSTER_PREFIX = 'factory-pg-'
/** A template (an initdb'd data dir kept for the next cluster to copy) lives under this prefix, which the stale sweep leaves alone. */
const TEMPLATE_PREFIX = 'factory-pgt-'
/** A template of another server version or initdb setup is removed once it is this old (a build that died, likewise). */
const STALE_TEMPLATE_MS = 24 * 60 * 60 * 1000
/** Names the initdb setup in the template's key: change it with the `initdb` arguments below. */
const TEMPLATE_SETUP = 'factory/C/UTF8/scram-sha-256/v1'

/** Removes the templates and unfinished builds that are not `keep` and have not been touched for a day. */
async function sweepStaleTemplates(keep: string): Promise<void> {
  const now = Date.now()
  for (const name of await readdir('/tmp').catch(() => [] as string[])) {
    if (!name.startsWith(TEMPLATE_PREFIX) || `/tmp/${name}` === keep) continue
    const info = await stat(join('/tmp', name)).catch(() => null)
    if (info && now - info.mtimeMs > STALE_TEMPLATE_MS) await rm(join('/tmp', name), { recursive: true, force: true })
  }
}
/** A test file's cluster lives for minutes; one this old belongs to a run that was killed before its teardown. */
const STALE_CLUSTER_MS = 2 * 60 * 60 * 1000

/** Stops the postmaster whose pid file is in `data`, if there is one: a `start` that failed can leave it behind. */
async function stopPostmaster(bin: string, data: string): Promise<void> {
  if (await Bun.file(join(data, 'postmaster.pid')).exists())
    await run([join(bin, 'pg_ctl'), '-D', data, '-m', 'immediate', '-w', 'stop']).catch(() => {})
}

/** Stops the cluster under `root` if one runs and removes the directory. */
async function stopClusterAt(bin: string, root: string): Promise<void> {
  await stopPostmaster(bin, join(root, 'data'))
  await rm(root, { recursive: true, force: true })
}

/** Attempts to start the server: a port the probe found free can be taken before the server binds it. */
const START_ATTEMPTS = 3

/**
 * Starts the server over the cluster's data dir on a free port. A failed start is tried again on a fresh port; the
 * data dir is kept, so only the start repeats.
 */
async function startOnFreePort(bin: string, root: string, data: string): Promise<number> {
  for (let attempt = 1; ; attempt++) {
    const port = await freePort()
    const serverOptions = `-c listen_addresses=127.0.0.1 -c unix_socket_directories=${root} -c fsync=off -c port=${port}`
    try {
      await run([join(bin, 'pg_ctl'), '-D', data, '-w', '-l', join(root, 'pg.log'), '-o', serverOptions, 'start'])
      return port
    } catch (error) {
      await stopPostmaster(bin, data)
      if (attempt >= START_ATTEMPTS) throw error
    }
  }
}

/**
 * The initdb'd data dir every cluster starts from, made once per server version and host: `initdb` took 0.7 s of the
 * ~1 s a cluster cost each of the ~65 test files that start one. Built beside its place and renamed into it, so
 * parallel test workers that find none each build one and the first rename wins; the others discard theirs. The
 * password is the template's, kept in its 0700 directory like the per-cluster pwfile was.
 */
async function templateFor(bin: string, prepare?: TemplatePrepare): Promise<Template> {
  const version = await new Response(Bun.spawn([join(bin, 'initdb'), '--version'], { stdout: 'pipe' }).stdout).text()
  const setup = `${bin}\n${version}\n${TEMPLATE_SETUP}\n${prepare?.key ?? ''}`
  const key = new Bun.CryptoHasher('sha256').update(setup).digest('hex').slice(0, 16)
  const root = `/tmp/${TEMPLATE_PREFIX}${key}`
  const read = async () => ({ data: join(root, 'data'), password: (await readFile(join(root, 'pw'), 'utf8')).trim() })
  if (await Bun.file(join(root, 'pw')).exists()) return read()
  await sweepStaleTemplates(root)

  const build = await mkdtemp(`/tmp/${TEMPLATE_PREFIX}build-`)
  try {
    if (prepare) {
      // the plain template, then what the caller keeps in every cluster of its own (a schema), applied once
      const plain = await templateFor(bin)
      await writeFile(join(build, 'pw'), plain.password, { mode: 0o600 })
      await copyData(plain.data, join(build, 'data'))
      const port = await startOnFreePort(bin, build, join(build, 'data'))
      const sql = new SQL(`postgres://factory:${plain.password}@127.0.0.1:${port}/postgres`, { max: 1 })
      try {
        await prepare.apply(sql)
      } finally {
        await sql.close()
        await run([join(bin, 'pg_ctl'), '-D', join(build, 'data'), '-m', 'fast', '-w', 'stop'])
      }
    } else {
      const password = randomBytes(18).toString('hex')
      await writeFile(join(build, 'pw'), password, { mode: 0o600 })
      await run([
        join(bin, 'initdb'),
        '-U',
        'factory',
        '--locale=C',
        '-E',
        'UTF8',
        '--auth=scram-sha-256',
        `--pwfile=${join(build, 'pw')}`,
        '-D',
        join(build, 'data'),
      ])
    }
    await rename(build, root).catch(async (error) => {
      if (!(await Bun.file(join(root, 'pw')).exists())) throw error
      await rm(build, { recursive: true, force: true })
    })
  } catch (error) {
    await rm(build, { recursive: true, force: true })
    throw error
  }
  return read()
}

/** Copies the template's data dir (a clone where the file system has them: no bytes are written on APFS). */
async function copyData(from: string, to: string): Promise<void> {
  await run(process.platform === 'darwin' ? ['cp', '-cR', from, to] : ['cp', '-R', '--reflink=auto', from, to])
}

let swept = false

/**
 * Once per process: stops and removes the clusters of runs that died without their teardown (a killed check, a timed
 * out start). Each leaked postmaster holds a System V shared memory segment and macOS allows 32 of them
 * (`kern.sysv.shmmni`), so a few dozen leaks make every later `initdb` fail with "could not create shared memory segment".
 */
async function sweepStaleClusters(bin: string): Promise<void> {
  if (swept) return
  swept = true
  const now = Date.now()
  const names = await readdir('/tmp').catch(() => [] as string[])
  for (const name of names) {
    if (!name.startsWith(CLUSTER_PREFIX)) continue
    const root = join('/tmp', name)
    const info = await stat(root).catch(() => null)
    if (info && now - info.birthtimeMs > STALE_CLUSTER_MS) await stopClusterAt(bin, root)
  }
}

/**
 * Starts a cluster in a temp dir. It listens on 127.0.0.1 because Bun's SQL client takes no unix socket from a URL, and
 * a server process gets its database as `DATABASE_URL`; the password (the template's, in a 0700 directory) keeps other local
 * users out. With `prepare`, the cluster starts from the template with that applied, not from an empty one.
 */
export async function startTestCluster(options: { prepare?: TemplatePrepare } = {}): Promise<TestCluster> {
  // /tmp, not os.tmpdir(): macOS temp paths can push the socket path past its length limit.
  const root = await mkdtemp(`/tmp/${CLUSTER_PREFIX}`)
  const data = join(root, 'data')
  const bin = await pgBinDir()
  let password = ''

  // `pg_ctl stop` is attempted whenever a postmaster.pid exists, not only after a `start` that returned: a `start -w`
  // that timed out on a loaded host leaves a running postmaster behind.
  const stopCluster = async () => {
    await stopClusterAt(bin, root)
  }

  let port: number
  try {
    await sweepStaleClusters(bin)
    const template = await templateFor(bin, options.prepare)
    password = template.password
    await copyData(template.data, data)
    port = await startOnFreePort(bin, root, data)
  } catch (error) {
    await stopCluster()
    throw error
  }

  const url = `postgres://factory:${password}@127.0.0.1:${port}/postgres`
  const sql = new SQL(url, { max: 4 })
  return {
    url,
    sql,
    stop: async () => {
      await sql.close()
      await stopCluster()
    },
  }
}
