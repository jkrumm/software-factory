import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { issueOfBranch, ProjectPlanModel } from '@software-factory/contract'
import { rowPlace } from '@software-factory/contract/plan-folder'
import { doneText } from './plan-tidy.ts'

/**
 * The landed Issue's plan row moves to its plan's `done/` on the branch that lands it, so closing a row adds no merge of
 * its own. The move is a commit of its own, never an amend: it holds files under `docs/` alone, which `agw review covered`
 * asks no review for, while an amended commit would be another change than the one reviewed once the base moved. A squash
 * lands it inside the one commit. A row the branch moved to `done/` by hand gets its `issue` and `outcome` the same way:
 * without them `factory plan check` fails on every checkout that pulls the move. `factory land --partial` moves nothing:
 * the row's work is not finished.
 */
const SUBJECT = /^docs(?:\(plan\))?: move row \S+ to done$/

export const isRowMove = (subject: string): boolean => SUBJECT.test(subject)

interface Ran {
  code: number
  out: string
  err: string
}

export interface RowShell {
  run(cmd: string[]): Promise<Ran>
}

export interface RowMove {
  root: string
  project: string
  branch: string
  /** the ref the branch lands on: a branch with no commit beyond it has nothing to carry the move */
  onto: string
}

const lastLine = (ran: Ran): string => (ran.err || ran.out).trim().split('\n').at(-1) || `exit ${ran.code}`

/** The Issue's open row, as the server's plan names it; whether this checkout still holds its file is the caller's. */
async function rowOfIssue(sh: RowShell, input: RowMove, issue: string) {
  const ran = await sh.run(['factory', 'plan', 'show', input.project, '--format', 'json'])
  if (ran.code !== 0) return { failed: `factory plan show ${input.project}: ${lastLine(ran)}` }
  let answer: unknown
  try {
    answer = JSON.parse(ran.out)
  } catch {
    return { failed: `factory plan show ${input.project} printed no JSON` }
  }
  const model = ProjectPlanModel.safeParse(answer)
  if (!model.success) return { failed: `factory plan show ${input.project} did not answer the expected shape` }
  const row = model.data.rows.find(
    (one) =>
      one.issue === `issue_${issue}` &&
      one.target === input.project &&
      one.path.startsWith('docs/plan/') &&
      rowPlace(one.path.slice('docs/plan/'.length))?.done === false,
  )
  return { row }
}

/**
 * Moves the open row file of the branch's Issue to `done/` with `issue` and `outcome: done` and commits it; a file the
 * branch already moved without them gets them. Says what it did, or why it left the row (null: there is nothing to do).
 * Never stops a land: `factory plan tidy` moves what stays.
 */
export async function moveLandedRow(sh: RowShell, input: RowMove): Promise<string | null> {
  const issue = issueOfBranch(input.branch)
  // a checkout with no plan folder asks the server nothing
  if (!issue || !existsSync(join(input.root, 'docs', 'plan'))) return null
  const git = (...args: string[]) => sh.run(['git', '-C', input.root, ...args])
  const ahead = await git('rev-list', '--count', `${input.onto}..HEAD`)
  if (ahead.code !== 0 || ahead.out.trim() === '0') return null
  const found = await rowOfIssue(sh, input, issue)
  if ('failed' in found) return `the row stays: ${found.failed}`
  const { row } = found
  if (!row) return null
  const from = row.path
  const to = join(dirname(from), 'done', basename(from))
  const left = (why: string) => `the row ${row.key} stays: ${why}`
  const open = existsSync(join(input.root, from))
  const source = open ? from : to
  if (!open && !existsSync(join(input.root, to))) return null
  if (open && existsSync(join(input.root, to))) return left('done/ already holds the key')
  const text = await readFile(join(input.root, source), 'utf8')
  const done = doneText(text, { ...row, outcome: 'done', closed: null })
  // a moved file that is no longer an open row is a done row already, or one for the plan check before the push
  if (!done.ok) return open ? left(done.reason) : null
  // the commit holds the row alone, so the index must hold nothing and the file be as committed
  const staged = await git('diff', '--cached', '--quiet')
  const own = await git('status', '--porcelain', '--', source)
  if (staged.code !== 0 || own.out.trim() !== '')
    return left('the checkout has uncommitted changes to it or to the index')
  const head = await git('rev-parse', 'HEAD')
  if (open) {
    await mkdir(join(input.root, dirname(to)), { recursive: true })
    const moved = await git('mv', from, to)
    if (moved.code !== 0) return left(lastLine(moved))
  }
  const undo = async (why: string) => {
    // only the paths of the move: nothing else of the checkout is touched
    await git('reset', '--quiet', head.out.trim(), '--', from, to)
    await git('checkout', '--quiet', head.out.trim(), '--', source)
    if (open) await rm(join(input.root, to), { force: true })
    return left(why)
  }
  await writeFile(join(input.root, to), done.text)
  const added = await git('add', '--', to)
  if (added.code !== 0) return undo(lastLine(added))
  const checked = await sh.run(['factory', 'plan', 'check', 'docs/plan'])
  if (checked.code !== 0) return undo(`factory plan check failed on the moved folder: ${lastLine(checked)}`)
  const committed = await git('commit', '--quiet', '-m', `docs: move row ${row.key} to done`)
  if (committed.code !== 0) return undo(`the commit failed: ${lastLine(committed)}`)
  return open
    ? `moved ${from} to done/ (issue_${issue}), committed`
    : `added issue and outcome to ${to} (issue_${issue}), committed`
}
