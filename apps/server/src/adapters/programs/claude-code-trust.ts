import { chmod, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { err, ok, portError, type Result } from '../../kernel/result.ts'
import { reportLine } from '../../kernel/telemetry.ts'

// The folder-trust entry a lead needs before it starts, written into every account's `.claude.json`. Claude Code sessions
// rewrite the same file, so it is replaced atomically and only when it did not change since it was read.

/** One account's `.claude.json`; only a failure in the account the lead starts on fails the start. */
export interface TrustFile {
  account: string
  path: string
  lead: boolean
}

export type ReadConfig = (path: string) => Promise<string>

const RETRIES = 3
const WORKTREES = '/.claude/worktrees/'

type Step = 'read' | 'write' | 'rename'
type Json = Record<string, unknown>

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT'

/** The same folder to a case-insensitive disk. */
const folded = (name: string): string => name.normalize('NFC').toLowerCase()

/** The entries of worktrees that are gone: only a clear "no such file" drops one. Each worktrees folder is listed once. */
async function deadWorktrees(keys: readonly string[], keep: string): Promise<string[]> {
  const roots = new Map<string, { key: string; name: string; deeper: boolean }[]>()
  for (const key of keys) {
    const at = key.indexOf(WORKTREES)
    if (at < 0 || key === keep) continue
    const [name, ...rest] = key.slice(at + WORKTREES.length).split('/')
    if (!name) continue
    const root = key.slice(0, at + WORKTREES.length - 1)
    const entries = roots.get(root) ?? []
    entries.push({ key, name, deeper: rest.length > 0 })
    roots.set(root, entries)
  }
  const dead: string[] = []
  for (const [root, entries] of roots) {
    let names: Set<string>
    try {
      names = new Set((await readdir(root)).map(folded))
    } catch (error) {
      if (!isMissing(error)) continue
      names = new Set()
    }
    for (const { key, name, deeper } of entries) {
      if (!names.has(folded(name))) dead.push(key)
      else if (deeper && (await stat(key).then(() => false, isMissing))) dead.push(key)
    }
  }
  return dead
}

/** Sets the entry in one file; a file that does not exist (an account never logged in) is left alone. */
async function trustIn(
  file: string,
  folder: string,
  read: ReadConfig,
  at: { step: Step },
  limit: AbortSignal,
): Promise<void> {
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    at.step = 'read'
    limit.throwIfAborted()
    let path: string
    let before: { ctimeNs: bigint; mode: bigint }
    try {
      // A linked file is written where it lies: a rename onto the link would replace the link.
      path = await realpath(file)
      before = await stat(path, { bigint: true })
    } catch (error) {
      if (isMissing(error)) return
      throw error
    }
    const text = await read(path)
    const config: unknown = JSON.parse(text)
    if (!isObject(config)) throw new Error(`${path} holds no object`)
    const projects = config.projects ?? {}
    if (!isObject(projects)) throw new Error(`${path}: projects is no object`)
    const entry = projects[folder]
    if (isObject(entry) && entry.hasTrustDialogAccepted === true) return
    for (const dead of await deadWorktrees(Object.keys(projects), folder)) delete projects[dead]
    projects[folder] = { ...(isObject(entry) ? entry : {}), hasTrustDialogAccepted: true }
    config.projects = projects

    at.step = 'write'
    limit.throwIfAborted()
    const temporary = join(dirname(path), `.claude.json.${crypto.randomUUID()}.tmp`)
    const mode = Number(before.mode & 0o777n)
    try {
      await writeFile(temporary, JSON.stringify(config, null, 2), { mode, flag: 'wx' })
      await chmod(temporary, mode)
      at.step = 'rename'
      const now = await stat(path, { bigint: true })
      // A start that was given up on changes nothing any more.
      limit.throwIfAborted()
      if (now.ctimeNs !== before.ctimeNs) continue
      // ctime is stamped on a coarse tick on some hosts: a write in the same tick as the stat leaves it as it was. So the
      // content is read again too, and a file that reads differently from what was parsed is read again.
      at.step = 'read'
      if ((await read(path)) !== text) continue
      at.step = 'rename'
      await rename(temporary, path)
      return
    } finally {
      await rm(temporary, { force: true })
    }
  }
  throw new Error(`${file} changed under each of ${RETRIES + 1} reads`)
}

const within = <T>(work: Promise<T>, limit: AbortSignal): Promise<T> =>
  new Promise((resolve, reject) => {
    const stop = (): void => reject(limit.reason)
    if (limit.aborted) stop()
    else limit.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject).finally(() => limit.removeEventListener('abort', stop))
  })

/** Two starts at once write one file in turn, so neither drops the other's entry. */
const turns = new Map<string, Promise<unknown>>()

function inTurn(path: string, run: () => Promise<void>, limit: AbortSignal): Promise<void> {
  const mine = (turns.get(path) ?? Promise.resolve()).then(() => within(run(), limit))
  turns.set(
    path,
    mine.catch(() => undefined),
  )
  return within(mine, limit)
}

/** Trusts `cwd` in every file, inside `timeoutMs`. The error begins with `trust entry`: failed starts are counted by it. */
export async function trustFolder(input: {
  cwd: string
  files: readonly TrustFile[]
  timeoutMs: number
  read?: ReadConfig
}): Promise<Result<void>> {
  const read = input.read ?? ((path: string) => readFile(path, 'utf8'))
  const limit = AbortSignal.timeout(input.timeoutMs)
  // Claude Code keys `projects` by the physical path.
  const folder = realpath(input.cwd)
  const failures = await Promise.all(
    input.files.map(async ({ account, path, lead }) => {
      const at: { step: Step } = { step: 'read' }
      try {
        const real = await within(folder, limit)
        await inTurn(path, () => trustIn(path, real, read, at, limit), limit)
        return null
      } catch (error) {
        const why = limit.aborted ? `did not finish in ${Math.round(input.timeoutMs / 1000)} s` : String(error)
        return { lead, detail: `trust entry for account ${account} failed at ${at.step}: ${why}` }
      }
    }),
  )
  for (const failure of failures) {
    if (failure && !failure.lead) reportLine('warn', failure.detail, 'leads.trust_failed')
  }
  const own = failures.find((failure) => failure?.lead)
  return own ? err(portError('gone', own.detail)) : ok(undefined)
}
