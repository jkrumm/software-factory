import { existsSync, rmSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { parseArgs } from 'node:util'
import { PlanKey } from '@software-factory/contract/plan'
import { EXIT, usage } from './exit.ts'
import type { Io } from './operation.ts'
import { render } from './output.ts'
import { checkFolder } from './plan-folder-check.ts'
import { legacyRows } from './plan-later.ts'
import { targetOf } from './plan-new.ts'
import { putFolder } from './plan-put-folder.ts'
import {
  Commands,
  GIT_MS,
  land,
  openTree,
  refuseWorkRows,
  type Scratch,
  type ShownRow,
  startedIssue,
} from './plan-put-shared.ts'

const USAGE =
  'factory plan put <project>/<plan> <key> --row @file|- | --folder <dir> [--drop <key> ...] [--dry-run] [--format json|plain]'

const SIGNALS = ['SIGHUP', 'SIGINT', 'SIGTERM'] as const

export function argumentsOf(argv: readonly string[]) {
  try {
    return parseArgs({
      args: [...argv],
      options: {
        row: { type: 'string' },
        folder: { type: 'string' },
        drop: { type: 'string', multiple: true },
        'dry-run': { type: 'boolean' },
        format: { type: 'string' },
      },
      allowPositionals: true,
    })
  } catch (error) {
    throw usage(error instanceof Error ? error.message : String(error), USAGE)
  }
}

async function rowTextOf(given: string | undefined, io: Io): Promise<string> {
  if (given === undefined || (given !== '-' && !given.startsWith('@')))
    throw usage('--row takes @<file> or - for stdin', USAGE)
  let text: string
  try {
    text = given === '-' ? await io.stdin() : await io.readFile(given.slice(1))
  } catch (error) {
    throw usage(`--row: ${error instanceof Error ? error.message : String(error)}`, USAGE)
  }
  if (text.trim() === '') throw usage('--row is empty', USAGE)
  return text.endsWith('\n') ? text : `${text}\n`
}

/** A row whose Issue a lead has had is that lead's: changing its file would change what it was told to build. */
async function refuseStarted(commands: Commands, project: string, key: string): Promise<void> {
  const plan = await commands.json<{ rows: ShownRow[] }>(['factory', 'plan', 'show', project])
  const number = await startedIssue(commands, plan.rows.find((row) => row.key === key)?.issue)
  if (number === null) return
  throw usage(
    `${project} row ${key} is Issue ${number}, which a lead has started: tell that Issue what changes`,
    '',
    `factory issue note ${number} "<what changes>"`,
  )
}

/** The work of one row's put. */
async function put(
  commands: Commands,
  io: Io,
  input: { project: string; plan: string; key: string; text: string; dryRun: boolean; format: 'json' | 'plain' },
  scratch: Scratch,
): Promise<number> {
  const { project, plan, key, text, dryRun, format } = input
  const { tree, base } = await openTree(commands, io, { project, plan }, scratch)
  const root = join(tree, 'docs', 'plan')
  const folder = join(root, plan)
  const file = join(folder, `${key}.yaml`)
  // the row as it was counts too: one that loses its `repo:` still reaches that repo
  const was = existsSync(file) ? [await io.readFile(file)] : []
  await refuseWorkRows(commands, io, project, [...was, text])
  const path = relative(tree, file)
  if (!existsSync(join(folder, 'plan.md')))
    throw usage(
      `no plan ${project}/${plan} on ${base}: docs/plan/${plan}/plan.md is not there`,
      '',
      `factory plan new ${project}/${plan} --name <words> --outcome <sentence>`,
    )
  if (existsSync(join(folder, 'done', `${key}.yaml`)))
    throw usage(`${key} is done (docs/plan/${plan}/done/${key}.yaml): a new step takes a new key`)
  const before = was[0] ?? null
  const result = before === null ? 'added' : before === text ? 'unchanged' : 'changed'
  if (result === 'unchanged') return answer(io, format, { project, plan, key, result, dryRun })
  await refuseStarted(commands, project, key)

  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, text)
  const legacy = join(tree, 'docs', 'plan.yaml')
  const checked = await checkFolder({
    target: { root, plan: folder, legacy },
    read: (at) => io.readFile(at),
    legacyRows: await legacyRows(legacy, io),
    project,
  })
  if (checked.problems.length > 0) {
    for (const problem of checked.problems)
      io.err(`${relative(tree, problem.file)}:${problem.line}: ${problem.message}\n`)
    throw usage(`nothing was written: ${checked.problems.length} problem(s) in the plan folder`)
  }
  if (dryRun) return answer(io, format, { project, plan, key, result, dryRun })

  await commands.must(['git', '-C', tree, 'add', '--', path])
  const verb = result === 'added' ? 'add' : 'change'
  await commands.must(['git', '-C', tree, 'commit', '--quiet', '-m', `docs(plan): ${verb} ${plan}/${key}`])
  await land(commands, project, tree)
  const commit = (await commands.must(['git', '-C', tree, 'rev-parse', 'HEAD'])).trim()

  // the row is landed: a server that cannot be asked leaves its state unknown, never a failed put
  let row: { state: string; reason: string | null } | undefined
  try {
    await commands.must(['factory', 'project', 'sync', '--fetch', 'true', '--landed', `${project}/${plan}/${key}`])
    const read = await commands.json<{ rows: ShownRow[] }>(['factory', 'plan', 'show', project])
    const found = read.rows.find((each) => each.key === key)
    if (found) row = { state: found.state, reason: found.reason }
  } catch (error) {
    io.err(`plan put: ${error instanceof Error ? error.message : String(error)}\n`)
  }
  if (!row)
    io.err(
      `plan put: ${commit.slice(0, 9)} is landed, the row's state is not read: factory project sync --fetch true --landed ${project}/${plan}/${key}\n`,
    )
  return answer(io, format, { project, plan, key, result, dryRun, commit, row: row ?? null })
}

function answer(
  io: Io,
  format: 'json' | 'plain',
  made: {
    project: string
    plan: string
    key: string
    result: 'added' | 'changed' | 'unchanged'
    dryRun: boolean
    commit?: string
    row?: { state: string; reason: string | null } | null
  },
): number {
  const { plan, key, result, dryRun, commit, row } = made
  const lines = [
    `${dryRun && result !== 'unchanged' ? 'would be ' : ''}${result}: ${plan}/${key}`,
    ...(commit ? [`commit: ${commit}`] : []),
    ...(commit ? [row ? `row: ${row.state}${row.reason ? `, ${row.reason}` : ''}` : 'row: state not read'] : []),
  ]
  io.out(render(format, { ok: true, ...made }, lines.join('\n')))
  return EXIT.ok
}

/**
 * `factory plan put`: one row of a plan (`<key> --row`), or a whole plan from a folder (`--folder`, `plan-put-folder.ts`),
 * landed with the caller's own git access from a temporary worktree of the project's default branch. The worktree and its
 * branch are removed however it ends.
 */
export async function planPutVerb(argv: readonly string[], io: Io): Promise<number> {
  const { values, positionals } = argumentsOf(argv)
  const format = values.format ?? 'plain'
  if (format !== 'json' && format !== 'plain') throw usage(`--format must be json or plain, got: ${format}`)
  const [target = '', key = '', ...rest] = positionals
  const { project, plan } = targetOf([target], USAGE)
  const dryRun = values['dry-run'] === true
  const folder = values.folder
  if (folder !== undefined) {
    if (positionals.length > 1 || values.row !== undefined)
      throw usage(`--folder takes no <key> and no --row: ${USAGE}`, USAGE)
    return await inScratch(io, plan, (commands, scratch) =>
      putFolder(commands, io, { project, plan, folder, drop: values.drop ?? [], dryRun, format }, scratch),
    )
  }
  if (values.drop !== undefined) throw usage('--drop goes with --folder', USAGE)
  if (rest.length > 0 || !PlanKey.safeParse(key).success) throw usage(`usage: ${USAGE}`, USAGE)
  const text = await rowTextOf(values.row, io)
  return await inScratch(io, key, (commands, scratch) =>
    put(commands, io, { project, plan, key, text, dryRun, format }, scratch),
  )
}

/** Runs a put with its scratch worktree, which is gone however it ends; a signal stops the running command. */
async function inScratch(
  io: Io,
  name: string,
  run: (commands: Commands, scratch: Scratch) => Promise<number>,
): Promise<number> {
  const commands = new Commands(io)
  const scratch: Scratch = { branch: `plan-put/${name}-${crypto.randomUUID().slice(0, 8)}` }
  for (const signal of SIGNALS) process.on(signal, commands.stop)
  try {
    return await run(commands, scratch)
  } catch (error) {
    if (!commands.signal) throw error
    io.err(`plan put: stopped by ${commands.signal}\n`)
    return 128 + constants.signals[commands.signal]
  } finally {
    await cleanUp(commands, io, scratch)
    for (const signal of SIGNALS) process.off(signal, commands.stop)
  }
}

async function cleanUp(commands: Commands, io: Io, scratch: Scratch) {
  const { dir, repo, branch } = scratch
  if (!dir || !repo) return
  const tree = join(dir, 'tree')
  // the link first: removing the worktree must never reach the checkout's dependencies
  rmSync(join(tree, 'node_modules'), { force: true })
  for (const cmd of [
    ['git', '-C', repo, 'worktree', 'remove', '--force', tree],
    ['git', '-C', repo, 'branch', '--quiet', '-D', branch],
  ]) {
    const ran = await commands.run(cmd, { cleanup: true, timeout: GIT_MS })
    if (ran.code !== 0) io.err(`plan put: left behind: ${cmd.join(' ')} failed: ${ran.err.trim()}\n`)
  }
  await rm(dir, { recursive: true, force: true })
}
