import type { SQL } from 'bun'
import { type RetroWorker, THRESHOLDS } from '@software-factory/contract'
import { hygieneWorker, type HygieneFinding, WORKER_CASES, workersOf } from '../kernel/workers.ts'
import { boundedRead } from './bounded.ts'
import { improveReads } from './improve-reads.ts'
import { readJudgments } from './judgments.ts'
import { isWorkRepo, loadOpenProjects } from './work.ts'

/**
 * Each model worker's answers over the judges' window (`THRESHOLDS.judges.windowDays`, cut at the counting epoch): the ledger of
 * every judge and, for hygiene's document judgment, the verdicts of its finders. The retro lead reads the cases of the weakest
 * against its prompt (`domains/improve/retro.ts`). `redact` (the read token) hides the words of a work repo's cases.
 */
export async function readWorkers(
  sql: SQL,
  options: { now: Date; epoch: Date | null; redact?: boolean },
): Promise<RetroWorker[]> {
  const judgments = await readJudgments(sql, {
    now: options.now,
    days: THRESHOLDS.judges.windowDays,
    epoch: options.epoch,
    newest: WORKER_CASES,
    ...(options.redact ? { redact: true } : {}),
  })
  const from = new Date(judgments.window.from).getTime()
  const { findings, open } = await boundedRead(sql, 30_000, async (tx) => {
    const classes = await improveReads(tx).classIssues('hygiene')
    const found: HygieneFinding[] = Object.entries(classes)
      .filter(([finder]) => finder.startsWith('judgment:'))
      .flatMap(([finder, issues]) => issues.map((issue) => ({ finder, issue })))
      .filter(({ issue }) => issue.filedAt.getTime() >= from && issue.filedAt.getTime() < options.now.getTime())
    return { findings: found, open: options.redact ? await loadOpenProjects(tx) : [] }
  })
  const redacted = options.redact ? (repo: string): boolean => isWorkRepo(repo, open) : undefined
  return workersOf(judgments, hygieneWorker(findings, redacted ? { redacted } : {}))
}
