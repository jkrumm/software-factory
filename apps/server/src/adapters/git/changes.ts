import type { ChangedFile, WorktreeChanges } from '../../domains/leads/ports.ts'
import { err, ok, portError } from '../../kernel/result.ts'
import { scrubKeys } from '../../kernel/scrub.ts'
import { GitTimeout, gitIn } from '../process.ts'
import { originDefault } from '../quality/git.ts'
import { directoryThere } from './directory-there.ts'

/** The whole answer's budget of git: a tree that takes longer is not one to look at from a page. */
const READ_MS = 5_000
/** The most of the unified text in one answer; what does not fit is named. */
const TEXT_MAX = 200 * 1024
/** The most files one answer names. */
const FILES_MAX = 2_000

/**
 * A file whose name says secret is named, never read into an answer: `.env` and its like, `*.pem`, `*.key`, and any name
 * that says secret or credential, code included: a secret can sit in a file of any format.
 */
export const namesASecret = (path: string): boolean =>
  /^\.env|\.env$|\.(pem|key)$|secret|credential/i.test(path.slice(path.lastIndexOf('/') + 1))

/**
 * Read-only: no lock on the index and no refresh of it, no program a repo's config could name for a diff, and no
 * `fsmonitor` daemon.
 */
const READ_ONLY = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false']
const DIFF = [
  'diff',
  '--no-ext-diff',
  '--no-textconv',
  '--no-renames',
  '--no-color',
  '--src-prefix=a/',
  '--dst-prefix=b/',
]

const lines = (text: string): string[] => text.split('\0').filter(Boolean)

/** `added\tremoved\tpath` of `diff --numstat -z`; a binary file's counts are `-`. */
function counted(stdout: string): Pick<ChangedFile, 'path' | 'added' | 'removed'>[] {
  return lines(stdout).map((line) => {
    const [added = '-', removed = '-', ...path] = line.split('\t')
    const count = (value: string) => (value === '-' ? null : Number(value))
    return { path: path.join('\t'), added: count(added), removed: count(removed) }
  })
}

/** A lead's worktree against where it left the default branch, the working tree as it stands. */
export const gitChanges = (options: { readMs?: number } = {}): WorktreeChanges => ({
  async read(worktree) {
    if (!(await directoryThere(worktree))) return ok({ kind: 'gone' })
    const deadline = Date.now() + (options.readMs ?? READ_MS)
    const left = () => Math.max(1, deadline - Date.now())
    const git = async (args: string[]): Promise<string> => {
      const done = await gitIn(worktree, [...READ_ONLY, ...args], { timeoutMs: left() })
      if (done.exitCode !== 0) throw new Error(`git ${args[0]} failed (exit ${done.exitCode})`)
      return done.stdout
    }
    try {
      const branch = await originDefault(worktree, { deadline })
      if (!branch) return err(portError('refused', 'the repo has no default branch of its remote to compare with'))
      const base = (await git(['merge-base', branch, 'HEAD'])).trim()
      const tracked = counted(await git([...DIFF, '--numstat', '-z', base]))
      const untracked = lines(await git(['ls-files', '--others', '--exclude-standard', '-z'])).map((path) => ({
        path,
        added: null,
        removed: null,
        untracked: true,
        text: null,
        withheld: null,
      }))
      let room = TEXT_MAX
      const files: ChangedFile[] = []
      for (const file of tracked.slice(0, FILES_MAX)) {
        const shown = { ...file, untracked: false, text: null }
        if (namesASecret(file.path)) files.push({ ...shown, withheld: 'secret' })
        else if (file.added === null) files.push({ ...shown, withheld: 'binary' })
        else if (room <= 0 || Date.now() >= deadline) files.push({ ...shown, withheld: 'cut' })
        else {
          // a diff that runs out of the time is cut like one with no room: the files read before it still show
          const raw = await git([...DIFF, base, '--', `:(literal)${file.path}`]).catch((error: unknown) => {
            if (error instanceof GitTimeout) return null
            throw error
          })
          const size = raw === null ? Number.POSITIVE_INFINITY : Buffer.byteLength(raw)
          if (raw === null || size > room) files.push({ ...shown, withheld: 'cut' })
          else {
            room -= size
            files.push({ ...shown, text: scrubKeys(raw), withheld: null })
          }
        }
      }
      const named = untracked.slice(0, Math.max(0, FILES_MAX - files.length))
      return ok({
        kind: 'read',
        files: [...files, ...named],
        more: tracked.length - files.length + untracked.length - named.length,
      })
    } catch (error) {
      return err(portError('unreadable', error instanceof Error ? error.message : String(error)))
    }
  },
})
