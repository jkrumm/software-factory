import { whenWords } from '@software-factory/contract'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { z } from 'zod'
import type { Io } from './operation.ts'
import { lockPid, reason } from './pid-lock.ts'
import { callerCwd } from './caller-cwd.ts'

/**
 * What a `deploy-lock` holder tells the calls that wait for it. `<project>.holder` names the holder (pid, command,
 * directory, since when). `<project>.<pid>.commit` is the commit its deploy script declared through
 * `FACTORY_DEPLOY_COMMIT_FILE`: only a declared commit counts, because a command's commit cannot be guessed from outside.
 */
const Holder = z.object({ pid: z.number(), command: z.array(z.string()), cwd: z.string(), since: z.string() })

/** Variables that change what a deploy does: a caller that sets one runs its own, whatever the holder deploys. */
export const DEPLOY_VARIABLES = ['FACTORY_REF', 'FACTORY_DEPLOY_FORCE', 'DRY_RUN']
const GIT_TIMEOUT_MS = 30_000
const SHA = /^[0-9a-f]{40}$/

interface Place {
  dir: string
  project: string
}

const holderFile = (at: Place) => join(at.dir, `${at.project}.holder`)
const commitFile = (at: Place, pid: number) => join(at.dir, `${at.project}.${pid}.commit`)

/**
 * Called once the lock is held: writes the record and returns the environment the command gets, plus the removal to run
 * before the lock is released. A record that cannot be written is said and the deploy runs.
 */
export function announceHolder(at: Place, command: string[], io: Io) {
  const declared = commitFile(at, process.pid)
  const clear = () => {
    rmSync(holderFile(at), { force: true })
    rmSync(declared, { force: true })
  }
  try {
    clear()
    const record = { pid: process.pid, command, cwd: callerCwd() ?? '', since: new Date().toISOString() }
    writeFileSync(holderFile(at), JSON.stringify(record))
  } catch (error) {
    io.err(`factory: deploy lock for ${at.project}: its holder cannot be recorded (${reason(error)})\n`)
  }
  return { env: { ...io.env, FACTORY_DEPLOY_COMMIT_FILE: declared }, clear }
}

/** The text of a file, undefined when it is not there; any other failure throws. */
function textOf(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

async function git(cwd: string, args: string[]) {
  const proc = Bun.spawn(['git', '-C', cwd, ...args], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: GIT_TIMEOUT_MS,
  })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, out: out.trim(), err: err.trim().split('\n').at(-1) || `git ${args[0]} exit ${code}` }
}

/** Where the command deploys from: `make -C <dir>`, else the caller's directory. */
function deployDir(command: string[]): string {
  const cwd = callerCwd() ?? '.'
  const [program, ...args] = command
  if (basename(program ?? '') !== 'make') return cwd
  return args.reduce((dir, word, i) => {
    if (word === '-C' || word === '--directory') return resolve(dir, args[i + 1] ?? '.')
    const joined = /^(?:-C|--directory=)(.+)$/.exec(word)?.[1]
    return joined === undefined ? dir : resolve(dir, joined)
  }, cwd)
}

/** The commit a caller needs live: origin's default branch as of now, which holds everything it has landed. */
async function neededCommit(dir: string): Promise<{ sha: string } | { unknown: string }> {
  const head = await git(dir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
  if (head.code !== 0) return { unknown: head.err }
  const fetched = await git(dir, ['fetch', '--quiet', 'origin', head.out.replace(/^origin\//, '')])
  if (fetched.code !== 0) return { unknown: fetched.err }
  const tip = await git(dir, ['rev-parse', head.out])
  return tip.code === 0 ? { sha: tip.out } : { unknown: tip.err }
}

/**
 * Runs on every poll of a waiting `deploy-lock`: names the holder once, and returns 0 (the wait ends, nothing runs) when
 * the commit the holder's deploy declared holds the caller's. A read that fails is said once and the call waits on.
 */
export function watchHolder(at: Place, lock: string, command: string[], io: Io) {
  const said = new Set<string>()
  const say = (line: string) => {
    if (said.has(line)) return
    said.add(line)
    io.err(`factory: deploy lock for ${at.project}: ${line}\n`)
  }
  const ownRun = DEPLOY_VARIABLES.some((name) => io.env[name])
  let needed: Awaited<ReturnType<typeof neededCommit>> | undefined

  return async (): Promise<number | undefined> => {
    const pid = lockPid(lock)
    if (pid === undefined) return undefined
    let holder: z.infer<typeof Holder>
    let declared: string | undefined
    try {
      const text = textOf(holderFile(at))
      const parsed = text === undefined ? undefined : Holder.parse(JSON.parse(text))
      if (parsed?.pid !== pid) {
        say(`waiting for pid ${pid}, which recorded nothing about its deploy`)
        return undefined
      }
      holder = parsed
      declared = textOf(commitFile(at, pid))?.trim()
    } catch (error) {
      say(`waiting for pid ${pid}; its record cannot be read (${reason(error)})`)
      return undefined
    }
    say(`waiting for pid ${pid}: "${holder.command.join(' ')}" in ${holder.cwd}, since ${whenWords(holder.since)}`)

    const same = JSON.stringify(holder.command) === JSON.stringify(command)
    if (ownRun || !same || declared === undefined || !SHA.test(declared)) return undefined
    needed ??= await neededCommit(deployDir(command))
    if ('unknown' in needed) {
      say(`cannot tell whether that deploy holds your commit (${needed.unknown}); waiting`)
      return undefined
    }
    const covers = await git(deployDir(command), ['merge-base', '--is-ancestor', needed.sha, declared])
    if (covers.code === 1) return undefined
    if (covers.code !== 0) {
      say(`cannot compare with ${declared.slice(0, 12)} (${covers.err}); waiting`)
      return undefined
    }
    say(
      `pid ${pid} is deploying ${declared.slice(0, 12)}, which holds ${needed.sha.slice(0, 12)}; not running. It is not live until that deploy ends: check before you ship, and run this again if it failed`,
    )
    return 0
  }
}
