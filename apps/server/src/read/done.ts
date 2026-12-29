import type { SQL } from 'bun'
import * as z from 'zod'
import { type DoneLine, type DoneModel, emptyUpkeep, UPKEEP_CLASSES } from '@software-factory/contract'
import { shipped } from '../kernel/digest-scope.ts'
import { projectOf } from '../kernel/project-of.ts'
import { loopReads } from './loops.ts'
import { loadProjects } from './project-page.ts'
import type { ProjectGroups } from './project-groups.ts'
import { productsOf } from './products.ts'
import { shipClassOf } from './ship-split.ts'
import { changeTitle } from './plain.ts'
import { issueNames, shortOf } from './short-name.ts'
import { REDACTED_TITLE } from './work.ts'

/**
 * What was done between two instants (`GET /v1/done`): the Issues that shipped (closed done or healed) split by the ship
 * split's one rule into the plan rows' and upkeep by class, the Issues dropped, and those whose Watch regressed. The window
 * is the caller's; nothing here reads the visit marker. Read-only SQL. An Issue of no project is left out, as the ship split leaves it.
 */

/** 07:00 yesterday on the host's clock: where a window begins when the caller names none. */
export function defaultFrom(now: Date): Date {
  const start = new Date(now)
  start.setDate(start.getDate() - 1)
  start.setHours(7, 0, 0, 0)
  return start
}

const Regressed = z.object({ issue_id: z.string(), repo: z.string() })

export async function readDone(
  sql: SQL,
  options: { now: Date; from: Date; to: Date; groups: ProjectGroups; productsFile: unknown; redact?: boolean },
): Promise<DoneModel> {
  const { now, from, to } = options
  const projects = await loadProjects(sql)
  const products = productsOf(options.productsFile, options.groups, projects)
  const inWindow = (at: Date): boolean => at.getTime() >= from.getTime() && at.getTime() <= to.getTime()
  const closed = (await loopReads(sql).digestIssues(from)).filter(
    (issue) => issue.state === 'closed' && inWindow(issue.at) && projectOf(projects, issue.repo) !== undefined,
  )
  const done = closed.filter(shipped)
  const classOf = await shipClassOf(
    sql,
    done.map((issue) => issue.id),
  )

  const names = await issueNames(
    sql,
    done.map((issue) => issue.id),
  )
  const lines: DoneLine[] = []
  const upkeep = emptyUpkeep()
  for (const issue of done) {
    const project = projectOf(projects, issue.repo)
    if (!project) continue
    const shippedClass = classOf(issue.id)
    if (!shippedClass.planned) {
      upkeep[shippedClass.upkeep]++
      continue
    }
    lines.push({
      product: products.productOf(project.name),
      project: project.name,
      row: shippedClass.row,
      title: options.redact && project.work ? REDACTED_TITLE : changeTitle(issue.title),
      short: options.redact && project.work ? REDACTED_TITLE : shortOf(names.get(issue.id), issue.title, issue.repo),
      issue: issue.id,
      at: issue.at.toISOString(),
    })
  }
  lines.sort(
    (a, b) => a.product.localeCompare(b.product, 'en') || a.at.localeCompare(b.at) || a.issue.localeCompare(b.issue),
  )

  const regressed = z.array(Regressed).parse(
    await sql`
    SELECT DISTINCT e.issue_id, i.repo
    FROM factory.issue_events e JOIN factory.issues i ON i.id = e.issue_id
    WHERE e.kind = 'regressed' AND e.result = 'applied' AND e.at >= ${from} AND e.at <= ${to}`,
  )

  return {
    at: now.toISOString(),
    from: from.toISOString(),
    to: to.toISOString(),
    totals: {
      shipped: done.length,
      dropped: closed.filter((issue) => issue.outcome === 'dropped').length,
      failed: regressed.filter((row) => projectOf(projects, row.repo) !== undefined).length,
    },
    planned: lines,
    upkeep: { count: UPKEEP_CLASSES.reduce((sum, name) => sum + upkeep[name], 0), byClass: upkeep },
  }
}
