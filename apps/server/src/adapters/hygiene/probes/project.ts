import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MAX_UNNEEDED_DONE_ROWS } from '@software-factory/contract'
import { parsePlan, parseYamlText } from '@software-factory/contract/plan'
import { checkProject } from '@software-factory/project-lint'
import type { PlanRowsRead, ProbeFinding } from '../../../domains/hygiene/hygiene-model.ts'
import type { Tools } from '../git.ts'
import { type Outcome, clean, finding, found, skipped, unjudging } from './finding.ts'

const FILE = 'project.yaml'
const PLAN_FILE = 'docs/plan.yaml'
const PLAN_KEY = `project:${PLAN_FILE}`
const HELD_KEY = `${PLAN_KEY}:held`
const KEY_LINE = 200

/** What one of the two files came to: its findings, if it has any, and a line for the run. */
interface FileRead {
  detail: string
  findings: ProbeFinding[]
}

async function lintProject(path: string): Promise<FileRead> {
  const text = await readFile(join(path, FILE), 'utf8')
  const { problems, warnings } = await checkProject(text, path, { readFile: (file) => readFile(file, 'utf8') })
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

/**
 * The plan of the checkout against the server's row states: its rows that are done and that no open or waiting row names,
 * and its held rows that rows not yet done wait for. Only rows the checkout still holds count, so the commit that prunes or
 * amends them reads green. `null`: it could not be judged.
 */
async function readPlan(path: string, rows: PlanRowsRead | undefined): Promise<FileRead | null> {
  if (!existsSync(join(path, PLAN_FILE))) return { detail: `no ${PLAN_FILE}`, findings: [] }
  const yaml = parseYamlText(await readFile(join(path, PLAN_FILE), 'utf8'))
  const parsed = yaml.ok ? parsePlan(yaml.value, null) : null
  if (!rows || !parsed?.ok) return null
  const present = new Set(parsed.plan.rows.map((row) => row.key))
  const unneeded = new Set(rows.unneededDone)
  const keys = parsed.plan.rows.flatMap((row) => (unneeded.has(row.key) ? [row.key] : []))
  const held = rows.held.filter((hold) => present.has(hold.row))
  const detail = `${PLAN_FILE}: ${keys.length} done row(s) nothing waits for, ${held.length} held row(s) others wait for`
  const findings: ProbeFinding[] = []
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
        `Hygiene: ${PLAN_FILE} has held rows that block others`,
        [
          `${held.length} held row(s) that rows not yet done wait for: an after_needs: shipped row waits held until a plan change.`,
        ],
        held.length,
      ),
      plan: held.map((hold) => `${hold.row} is held by ${hold.heldBy.join(', ')}; blocks ${hold.blocks.join(', ')}`),
      reproduce: `factory plan show ${rows.project} --format plain`,
    })
  }
  return { detail, findings }
}

/**
 * The repo's `project.yaml` through the lint `factory project check` runs, so the two never disagree (a broken file and every
 * warning but an advisory one are one finding), and its plan (`readPlan`): done rows nothing waits for, and held rows others
 * wait for, a finding each.
 */
export async function projectProbe(_tools: Tools, path: string, rows?: PlanRowsRead): Promise<Outcome> {
  if (!existsSync(join(path, FILE))) return skipped(`no ${FILE}`)
  const project = await lintProject(path)
  const plan = await readPlan(path, rows)
  const reads = [project, ...(plan ? [plan] : [])]
  const findings = reads.flatMap((read) => read.findings)
  const detail = [...reads.map((read) => read.detail), ...(plan ? [] : [`${PLAN_FILE}: not judged`])].join('; ')
  return unjudging(findings.length ? found(detail, findings) : clean(detail), plan ? [] : [PLAN_KEY, HELD_KEY])
}
