import { type FixCommit, parseFixSubject } from '../../domains/hygiene/fix-commits.ts'
import { type FixBlame, isRevertSubject, oldCodeLines } from '../../domains/hygiene/fix-follow.ts'
import type { FixCommitReader } from '../../domains/hygiene/ports.ts'
import { PassStopped } from '../../kernel/pass-stop.ts'
import { err, ok, portError, type Result } from '../../kernel/result.ts'
import { CannotExecute } from '../process.ts'
import { originDefault, type RepoLocator } from './checkout.ts'
import { defaultTools, gitOut, ProcessFailed, type Tools } from './git.ts'

const FETCH_TIMEOUT_MS = 90_000
const FIELD = '\u001f'

/** One block of `git log --format=%x00%H<US>%cI<US>%s<US>`: the commit if its subject is a conventional fix or a revert. */
function commitOf(block: string): FixCommit | null {
  const [sha = '', iso = '', subject = ''] = block.split(FIELD)
  const committedAt = new Date(iso)
  const parsed = parseFixSubject(subject)
  const revert = !parsed && isRevertSubject(subject)
  if (!sha || Number.isNaN(committedAt.getTime()) || (!parsed && !revert)) return null
  return { sha, committedAt, subject: subject.trim(), scope: parsed?.scope ?? null, revert }
}

const PORCELAIN_HEADER = /^([0-9a-f]{40,64}) \d+ (\d+)/

/** `-L a,b` for each run of consecutive line numbers. */
function lineRanges(lines: readonly number[]): string[] {
  const ranges: [number, number][] = []
  for (const line of lines) {
    const last = ranges.at(-1)
    if (last && line === last[1] + 1) last[1] = line
    else ranges.push([line, line])
  }
  return ranges.flatMap(([from, to]) => ['-L', `${from},${to}`])
}

/** The old code lines `sha` removed or rewrote, blamed on its first parent. A commit with no parent changed none. */
async function blameFix(tools: Tools, dir: string, sha: string): Promise<FixBlame> {
  const parent = (await gitOut(tools, dir, ['log', '-1', '--format=%P', sha, '--'])).trim().split(' ')[0]
  if (!parent) return { codeLines: 0, links: [] }
  const diff = await gitOut(tools, dir, [
    'diff',
    '-U0',
    '-M',
    '--no-color',
    '--no-ext-diff',
    '--no-textconv',
    '--src-prefix=a/',
    '--dst-prefix=b/',
    parent,
    sha,
    '--',
  ])
  const links = new Map<string, number>()
  let codeLines = 0
  for (const file of oldCodeLines(diff)) {
    const wanted = new Set(file.lines)
    const out = await gitOut(tools, dir, [
      'blame',
      '--porcelain',
      '-w',
      ...lineRanges(file.lines),
      parent,
      '--',
      file.path,
    ])
    for (const line of out.split('\n')) {
      const header = PORCELAIN_HEADER.exec(line)
      if (!header?.[1] || !wanted.has(Number(header[2]))) continue
      codeLines++
      links.set(header[1], (links.get(header[1]) ?? 0) + 1)
    }
  }
  return { codeLines, links: [...links].map(([blamed, lines]) => ({ sha: blamed, lines })) }
}

/** `use` in the repo's directory; a git command that failed or did not finish is the port's error. */
async function inRepo<T>(repos: RepoLocator, repo: string, use: (dir: string) => Promise<T>): Promise<Result<T>> {
  const located = await repos.locate(repo)
  if (!located.ok) return located
  try {
    return ok(await use(located.value))
  } catch (error) {
    // not the port's failure: the pass ends here, unrecorded
    if (error instanceof PassStopped) throw error
    if (error instanceof ProcessFailed) return err(portError(error.kind, error.message))
    if (error instanceof CannotExecute) return err(portError('gone', error.message))
    return err(portError('gone', `reading the fix commits of ${repo} failed: ${String(error)}`))
  }
}

/**
 * The fix and revert commits of a project's default branch since `since`: `git log --no-merges` on origin's default
 * branch (after a fetch, as the hygiene checkout finds it); what a fix changed, by `git blame` on its first parent; and
 * the commits a landed range added. Read only, and each git process has a timeout.
 */
export function createFixCommitReader(options: { repos: RepoLocator; git?: string }): FixCommitReader {
  const tools: Tools = defaultTools(options.git)
  return {
    read(repo, since) {
      return inRepo(options.repos, repo, async (dir) => {
        await gitOut(tools, dir, ['fetch', '-q', 'origin'], FETCH_TIMEOUT_MS)
        const branch = await originDefault(tools, dir)
        if (!branch) throw new ProcessFailed(`no origin default branch in ${dir}`, 'refused')
        const out = await gitOut(
          tools,
          dir,
          ['log', '--no-merges', `--since=${since.toISOString()}`, `--format=%x00%H%x1f%cI%x1f%s%x1f`, branch, '--'],
          FETCH_TIMEOUT_MS,
        )
        const commits: FixCommit[] = []
        for (const block of out.split('\0').slice(1)) {
          const commit = commitOf(block)
          if (commit) commits.push(commit)
        }
        return commits
      })
    },

    blame(repo, sha) {
      return inRepo(options.repos, repo, (dir) => blameFix(tools, dir, sha))
    },

    range(repo, base, head) {
      return inRepo(options.repos, repo, async (dir) => {
        const shas = (await gitOut(tools, dir, ['rev-list', `${base}..${head}`, '--'])).split('\n').filter(Boolean)
        const at = new Date((await gitOut(tools, dir, ['log', '-1', '--format=%cI', head, '--'])).trim())
        if (shas.length === 0 || Number.isNaN(at.getTime())) throw new ProcessFailed(`${base}..${head} holds no commit`)
        return { shas, landedAt: at }
      })
    },
  }
}
