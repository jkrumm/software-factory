import type { KpiModel, KpiPart } from '@software-factory/contract'
import { isWorkRepo, type OpenProject, REDACTED_REPO } from './work.ts'

/** The parts that name a repo, by the start of their key: `<prefix>:<repo>` (`fix_follow_72h`, `room_wait`, `ci_runs`, `ci_failed`). */
const REPO_PART = /^(repo|room_wait|ci_runs|ci_failed):(.+)$/

/** The parts of the work repos of one prefix as one nameless part: a ratio from the summed counts, a duration summed. */
function mergeRepoParts(parts: readonly KpiPart[], open: readonly OpenProject[]): KpiPart[] {
  const out = new Map<string, KpiPart>()
  for (const part of parts) {
    const [, prefix, repo] = REPO_PART.exec(part.key) ?? []
    if (repo === undefined || !isWorkRepo(repo, open)) {
      out.set(part.key, part)
      continue
    }
    const key = `${prefix}:${REDACTED_REPO}`
    const had = out.get(key)
    // a label is the repo itself or ends with it (`Waited for room, not started: <repo>`)
    const label = had?.label ?? `${part.label.slice(0, -repo.length)}${REDACTED_REPO}`
    if (part.count === undefined || part.n === undefined) {
      out.set(key, { ...part, key, label, value: (had?.value ?? 0) + part.value })
      continue
    }
    const count = (had?.count ?? 0) + part.count
    const n = (had?.n ?? 0) + part.n
    out.set(key, { ...part, key, label, count, n, value: count / n })
  }
  return [...out.values()]
}

/** The KPI table as the read token sees it: every figure stays, the parts by repo of work repos are one nameless part. */
export function redactKpis(model: KpiModel, open: readonly OpenProject[]): KpiModel {
  return {
    ...model,
    kpis: model.kpis.map((kpi) => ({
      ...kpi,
      parts: mergeRepoParts(kpi.parts, open),
      beside: mergeRepoParts(kpi.beside, open),
    })),
  }
}
