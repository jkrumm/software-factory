import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { revivers } from '../../support/revivers.ts'
import { calmAim, calmHost, fileIncident, fileIssue } from '../flow.ts'
import { factory, type ServerProcess, startServer, startWorld, type World } from '../harness.ts'
import {
  type AccountRow,
  endExhaustion as endAccountExhaustion,
  renewSamples,
  setAccounts,
  setMemory,
} from '../host.ts'

/** What a repo of the lab has on its default branch. */
export interface RepoFiles {
  /** the text of `project.yaml`; absent: no project file */
  project?: string
  /** the text of `docs/plan.yaml` */
  plan?: string
}

export type { AccountRow }

const gitWith = async (extraEnv: Record<string, string>, cwd: string, ...args: string[]) => {
  const proc = Bun.spawn(['git', '-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', ...extraEnv },
  })
  const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited])
  if (code !== 0) throw new Error(`git ${args.join(' ')}: ${err}`)
}
const git = (cwd: string, ...args: string[]) => gitWith({}, cwd, ...args)

/** `{ error: … }` of a failed command, as the CLI prints it on stderr. */
export interface CliFailure {
  kind: string
  code: string | null
  message: string
  hint: string
  details: Record<string, unknown>
}

export interface CliResult {
  code: number
  out: string
  err: string
  /** stdout as JSON, when it is */
  json: unknown
  /** the error line on stderr of a failed command */
  failure: CliFailure | null
}

/**
 * A server process with real git repos under a repo root, a fake account picker and a fake `sysctl` it reads memory
 * from, so a scenario sets the windows and the memory the way the host would show them. Nothing here reaches the host's
 * own `hc`, `agw`, accounts or memory.
 */
export interface Lab {
  world: World
  server: ServerProcess
  /** the repo root, after `realpath` */
  root: string
  /** runs `factory <args>` against the server */
  cli(args: string[], env?: Record<string, string>): Promise<CliResult>
  /** files an Issue and returns its id: `issue new` for a feature, a door alert for an incident */
  file(repo: string, title: string, kind?: 'feature' | 'incident'): Promise<string>
  /** replaces the picker's accounts (read at the next poll: `factory capacity refresh`) */
  accounts(rows: AccountRow[]): Promise<void>
  /** the reset of a limit-hit account passes: the mark a refused lead left on it ends (the samples never lift it) */
  endExhaustion(account: string): Promise<void>
  /** sets what the host's memory reads */
  memory(input: { swapUsedMb: number; swapouts?: number }): Promise<void>
  /** commits files to a repo's default branch; `message` and `date` (author and committer) default to "update" and now */
  /** writes the files and commits; a null text deletes the file */
  commit(repo: string, files: Record<string, string | null>, options?: { message?: string; date?: Date }): Promise<void>
  stop(): Promise<void>
}

export async function startLab(options: {
  repos: Record<string, RepoFiles>
  accounts?: AccountRow[]
  env?: Record<string, string>
  /** the slots the aim allows, for a scenario about the slot line; unset, a roomy count */
  slotAim?: number
  /** gives every repo a bare `origin` with its default branch pushed, so a lead can start in a worktree of it */
  leads?: boolean
  /** a world the caller made (to put its own files in `world.bin` first); the lab stops it with itself */
  world?: World
}): Promise<Lab> {
  const world = options.world ?? (await startWorld())
  const base = await mkdtemp('/tmp/factory-lab-')
  const root = await realpath(await mkdir(join(base, 'src'), { recursive: true }).then(() => join(base, 'src')))
  for (const [name, files] of Object.entries(options.repos)) {
    const path = join(root, name)
    await mkdir(path, { recursive: true })
    await git(path, 'init', '-q', '-b', 'main')
    await writeFile(join(path, 'README.md'), name)
    if (files.project) await writeFile(join(path, 'project.yaml'), files.project)
    if (files.plan) {
      await mkdir(join(path, 'docs'), { recursive: true })
      await writeFile(join(path, 'docs', 'plan.yaml'), files.plan)
    }
    await git(path, 'add', '-A')
    await git(path, 'commit', '-q', '-m', 'init')
    if (!options.leads) continue
    const origin = join(base, 'origins', `${name}.git`)
    await mkdir(origin, { recursive: true })
    await git(origin, 'init', '-q', '--bare', '-b', 'main')
    await git(path, 'remote', 'add', 'origin', origin)
    await git(path, 'push', '-q', 'origin', 'main')
    await git(path, 'fetch', '-q', 'origin')
  }

  const accounts = (rows: AccountRow[]) => setAccounts(world.bin, rows)
  const endExhaustion = (account: string) => endAccountExhaustion(world.bin, account)
  const memory = (input: { swapUsedMb: number; swapouts?: number }) => setMemory(world.bin, input)
  await accounts(options.accounts ?? [{ id: 'me' }])
  await memory({ swapUsedMb: 1024 })

  const env = {
    FACTORY_REPO_ROOTS: root,
    // a lost terminal is noticed at the next pass
    FACTORY_GRACE_MS: '0',
    ...options.env,
  }
  const flow = { world, server: await startServer(world, { env }), slotAim: options.slotAim }
  // Before each test: a server that does not answer 200 (a test's timeout killed it, or it still drains from that) is
  // replaced on its port. One the test stopped with stop() stays down.
  const revive = async () => {
    const { url, port, proc, stopRequested } = flow.server
    if (stopRequested) return
    const up = await fetch(`${url}/health`).then(
      (response) => response.status === 200,
      () => false,
    )
    if (up) return
    proc.kill('SIGKILL')
    await flow.server.exited()
    flow.server = await startServer(world, { env: { ...env, PORT: String(port) } })
  }
  revivers.add(revive)
  await calmAim(world, options.slotAim)

  return {
    world,
    get server() {
      return flow.server
    },
    root,
    cli: async (args, env = {}) => {
      await renewSamples(world.bin)
      if (args[0] === 'capacity') await calmHost(world, options.slotAim)
      const result = await factory(world, args, { FACTORY_URL: flow.server.url, ...env })
      let json: unknown = null
      try {
        json = result.out.trim() ? JSON.parse(result.out) : null
      } catch {
        // plain output
      }
      let failure: CliFailure | null = null
      try {
        failure = result.err.trim() ? (JSON.parse(result.err) as { error: CliFailure }).error : null
      } catch {
        // not an error line
      }
      return { ...result, json, failure }
    },
    file: (repo, title, kind = 'feature') =>
      kind === 'incident' ? fileIncident(flow, { repo, title }) : fileIssue(flow, { repo, title }),
    accounts,
    endExhaustion,
    memory,
    commit: async (repo, files, commitOptions = {}) => {
      const path = join(root, repo)
      for (const [file, text] of Object.entries(files)) {
        if (text === null) {
          await rm(join(path, file))
          continue
        }
        await mkdir(join(path, file, '..'), { recursive: true })
        await writeFile(join(path, file), text)
      }
      await git(path, 'add', '-A')
      const when = commitOptions.date?.toISOString()
      await gitWith(
        when ? { GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when } : {},
        path,
        'commit',
        '-q',
        '-m',
        commitOptions.message ?? 'update',
      )
      if (options.leads) await git(path, 'push', '-q', 'origin', 'main')
    },
    stop: async () => {
      revivers.delete(revive)
      await flow.server.stop()
      await world.stop()
      await rm(base, { recursive: true, force: true })
    },
  }
}
