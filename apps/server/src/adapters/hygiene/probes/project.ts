import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MAX_UNNEEDED_DONE_ROWS } from '@software-factory/contract'
import { type PlanRow, parsePlan, parseYamlText } from '@software-factory/contract/plan'
import { rowPlace } from '@software-factory/contract/plan-folder'
import { checkProject } from '@software-factory/project-lint'
import type { PlanRowsRead, ProbeFinding } from '../../../domains/hygiene/hygiene-model.ts'
import { PLAN_TIDY_KEY } from '../../../kernel/recurring-findings.ts'
import type { Tools } from '../git.ts'
import { type Outcome, clean, finding, found, skipped, unjudging } from './finding.ts'

const FILE = 'project.yaml'
const PLAN_FILE = 'docs/plan.yaml'
const PLAN_DIR = 'docs/plan'
const PLAN_KEY = `project:${PLAN_FILE}`
const HELD_KEY = `${PLAN_KEY}:held`
const SPLIT_KEY = `${PLAN_KEY}:split`
const KEY_LINE = 200

/** What one of the two files came to: its findings, if it has any, and a line for the run. */
interface FileRead {
  detail: string
  findings: ProbeFinding[]
  /** finding keys this read gives no verdict on */
  unjudged?: string[]
}

async function lintProject(path: string): Promise<FileRead> {
  const text = await readFile(join(path, FILE), 'utf8')
  const { problems, warnings } = await checkProject(
    text,
    path,
    { readFile: (file) => readFile(file, 'utf8') },
    { committed: true },
  )
  const all = [...problems, ...warnings.filter((warning) => !warning.advisory)]
  if (!all.length) return { detail: `${FILE} passes factory project check`, findings: [] }
  const lines = all.map((problem) => `${FILE}:${problem.line}: ${problem.message}`)
  return {
    detail: `${FILE}: ${problems.length} problem(s), ${all.length - problems.length} warning(s)`,
    findings: [
      {
        ...finding('project', `project:${FILE}`, `Hygiene: ${FILE} has problems`, lines, all.length),
        reproduce: 'factory project check project.yaml',
      },
    ],
  }
}

/**
 * The one-time move of a `docs/plan.yaml` with rows into a plan folder: one finding a repo, gone once the file holds
 * `rows: []` or the folder exists.
 */
function splitFinding(project: string, rows: readonly PlanRow[], twins: readonly string[]): ProbeFinding {
  const stubs = rows.filter((row) => row.issue !== undefined && row.title === undefined).length
  const show = `factory plan show ${project} --format json`
  return {
    ...finding(
      'project',
      SPLIT_KEY,
      'Hygiene: split docs/plan.yaml into a plan folder',
      [
        `${PLAN_FILE} holds ${rows.length} row(s), ${stubs} of them stubs, and there is no ${PLAN_DIR}/.`,
        ...(twins.length
          ? [
              `The same file, byte for byte, is the plan of ${twins.join(', ')}.`,
              'Never split a clone: if another repo owns this plan, close as dropped and name it.',
            ]
          : []),
      ],
      rows.length,
    ),
    plan: [
      'The procedure:',
      `1. Before: save \`${show}\` to a file outside the repo.`,
      `2. \`factory plan split ${PLAN_FILE} --by-prefix --verify\`; it leaves the file with rows: [].`,
      `3. \`factory plan check ${PLAN_DIR}\`, then land the change as a plan-only commit.`,
      `4. \`factory project sync\`, then compare each row's state with the saved file: every one is the same.`,
      ...(rows.some((row) => row.facts && 'brief' in row.facts)
        ? ['A brief file a row names in facts.brief stays where it is, under the same path.']
        : []),
    ],
    reproduce: `factory plan show ${project} --format plain`,
  }
}

/** The keys as lines a signal can carry, none of them cut. */
function wrapped(keys: readonly string[]): string[] {
  const lines: string[] = []
  for (const key of keys) {
    const last = lines.at(-1)
    if (last !== undefined && last.length + key.length + 2 <= KEY_LINE) lines[lines.length - 1] = `${last}, ${key}`
    else lines.push(key)
  }
  return lines
}

/** The keys of the open rows of the checkout's plan folder: `docs/plan/<plan>/<key>.yaml`, not `done/`. */
async function folderKeys(path: string): Promise<string[]> {
  if (!existsSync(join(path, PLAN_DIR))) return []
  const files = await readdir(join(path, PLAN_DIR), { recursive: true })
  return files.flatMap((file) =>
    file.endsWith('.yaml') && rowPlace(file)?.done === false ? [file.slice(file.lastIndexOf('/') + 1, -5)] : [],
  )
}

/**
 * The plan of the checkout against the server's row states: a plan file with rows and no folder (`splitFinding`), its
 * rows that are done and that no open or waiting row names,
 * and its held rows that rows not yet done wait for, in `docs/plan.yaml` or the plan folder (whose done rows stay in
 * `done/`, so the first finding is the file's alone). Only rows the checkout still holds count, so the commit that prunes or
 * amends them reads green. `null`: it could not be judged.
 */
async function readPlan(path: string, rows: PlanRowsRead | undefined): Promise<FileRead | null> {
  const folder = await folderKeys(path)
  const legacy = existsSync(join(path, PLAN_FILE))
  if (!legacy && folder.length === 0) return { detail: `no ${PLAN_FILE}`, findings: [] }
  const yaml = legacy ? parseYamlText(await readFile(join(path, PLAN_FILE), 'utf8')) : null
  const parsed = yaml?.ok ? parsePlan(yaml.value, null) : null
  if (!rows || (legacy && !parsed?.ok)) return null
  const legacyRows = parsed?.ok ? parsed.plan.rows : []
  const written = legacyRows.map((row) => row.key)
  const present = new Set([...written, ...folder])
  const unneeded = new Set(rows.unneededDone)
  const keys = written.filter((key) => unneeded.has(key))
  const held = rows.held.filter((hold) => present.has(hold.row))
  // named after where the held rows are: a split `docs/plan.yaml` may stay behind with no rows
  const file = !legacy || held.some((hold) => folder.includes(hold.row)) ? PLAN_DIR : PLAN_FILE
  const detail = `${file}: ${keys.length} done row(s) nothing waits for, ${held.length} held row(s) others wait for`
  const findings: ProbeFinding[] = []
  const split = legacyRows.length && !existsSync(join(path, PLAN_DIR)) ? rows.split : undefined
  if (split && 'twins' in split) findings.push(splitFinding(rows.project, legacyRows, split.twins))
  if (keys.length > MAX_UNNEEDED_DONE_ROWS) {
    findings.push({
      ...finding(
        'project',
        PLAN_KEY,
        `Hygiene: ${PLAN_FILE} holds done rows`,
        [
          `${keys.length} done rows that no open or waiting row names in after (the bar is ${MAX_UNNEEDED_DONE_ROWS}).`,
          'Delete each of them; the plan holds open rows only (software-factory docs/plan.md "Pruning").',
        ],
        keys.length,
      ),
      plan: ['The rows:', ...wrapped(keys)],
      reproduce: `factory project show ${rows.project} --format plain`,
    })
  }
  if (held.length) {
    findings.push({
      ...finding(
        'project',
        HELD_KEY,
        `Hygiene: ${file} has held rows that block others`,
        [
          `${held.length} held row(s) that rows not yet done wait for: an after_needs: shipped row waits held until a plan change.`,
        ],
        held.length,
      ),
      plan: held.map((hold) => `${hold.row} is held by ${hold.heldBy.join(', ')}; blocks ${hold.blocks.join(', ')}`),
      reproduce: `factory plan show ${rows.project} --format plain`,
    })
  }
  if (!split || !('held' in split)) return { detail, findings }
  // held back by someone else's hand: neither raised nor green
  return { detail: `${detail}; no split filed: ${split.held}`, findings, unjudged: [SPLIT_KEY] }
}

/**
 * The plan folder's closed rows that still sit among its open ones. Only files the checkout holds count, so the commit that
 * moves them reads green. `null`: it could not be judged.
 */
async function readFolder(path: string, rows: PlanRowsRead | undefined): Promise<FileRead | null> {
  if (!existsSync(join(path, PLAN_DIR))) return { detail: `no ${PLAN_DIR}/`, findings: [] }
  if (!rows) return null
  const closed = new Set(rows.closed)
  const keys = (await folderKeys(path)).filter((key) => closed.has(key)).sort()
  const detail = `${PLAN_DIR}/: ${keys.length} closed row(s) among the open ones`
  if (!keys.length) return { detail, findings: [] }
  return {
    detail,
    findings: [
      {
        ...finding(
          'project',
          PLAN_TIDY_KEY,
          `Hygiene: ${PLAN_DIR}/ holds closed rows`,
          [
            `${keys.length} row(s) whose Issue is closed are still open row files.`,
            'Run `factory plan tidy`, then `factory plan check`, and land the moves as a plan-only commit.',
          ],
          keys.length,
        ),
        plan: ['The rows:', ...wrapped(keys)],
        reproduce: 'factory plan tidy',
      },
    ],
  }
}

/**
 * The repo's `project.yaml` through the lint `factory project check` runs, so the two never disagree (a broken file and every
 * warning but an advisory one are one finding), its plan file (`readPlan`): rows with no plan folder yet, done rows nothing waits for, and held rows others
 * wait for, a finding each; and its plan folder (`readFolder`): closed rows not yet in `done/`.
 */
export async function projectProbe(
  _tools: Tools,
  path: string,
  rows?: PlanRowsRead,
  /** a work repo: its plans are on the factory's host, and a finding about a plan file here would have a lead commit one */
  work = false,
): Promise<Outcome> {
  if (!existsSync(join(path, FILE))) return skipped(`no ${FILE}`)
  const project = await lintProject(path)
  const notHere = { detail: 'plans of a work repo: not in it', findings: [], unjudged: [] }
  const plan = work ? notHere : await readPlan(path, rows)
  const folder = work ? notHere : await readFolder(path, rows)
  const reads = [project, ...(plan ? [plan] : []), ...(folder ? [folder] : [])]
  const findings = reads.flatMap((read) => read.findings)
  const detail = [
    ...reads.map((read) => read.detail),
    ...(plan ? [] : [`${PLAN_FILE}: not judged`]),
    ...(folder ? [] : [`${PLAN_DIR}/: not judged`]),
  ].join('; ')
  const unjudged = [
    ...(plan ? (plan.unjudged ?? []) : [PLAN_KEY, HELD_KEY, SPLIT_KEY]),
    ...(folder ? [] : [PLAN_TIDY_KEY]),
  ]
  return unjudging(findings.length ? found(detail, findings) : clean(detail), unjudged)
}
