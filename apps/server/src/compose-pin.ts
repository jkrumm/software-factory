import type { NeedsModel, PlanRoadmapModel, RunwayModel } from '@software-factory/contract'
import type { FinishedInput } from './app/loops/pin-board.ts'
import type { SQL } from 'bun'
import { slateOf } from './app/planning-slate.ts'
import { DEFAULT_PRODUCTS_FILE } from './api/read-roadmap.ts'
import { shipped } from './kernel/digest-scope.ts'
import { projectOf } from './kernel/project-of.ts'
import { loopReads } from './read/loops.ts'
import { readNeeds, needsModel } from './read/needs.ts'
import { loadProjects } from './read/project-page.ts'
import type { QueueReasons } from './read/flow.ts'
import { readPlanRoadmap } from './read/plan-roadmap.ts'
import { readProjectGroups } from './read/project-groups.ts'
import { readProductsFile, type RoadmapPlans } from './read/roadmap.ts'
import { readRunway } from './read/runway.ts'
import { plain } from './read/words.ts'
import { REDACTED_TITLE } from './read/work.ts'

/** What the pin's three reads are built from: the routes' own inputs, so the pin and `factory read` agree. */
export interface PinReadDeps {
  sql: SQL
  queueReasons: () => Promise<QueueReasons | null>
  seatTable: Parameters<typeof readRunway>[1]['seatTable']
  projectGroupsFile: string
  longWaitMs: number
  epoch: NonNullable<Parameters<typeof readNeeds>[2]>['epoch']
  roadmapPlans: RoadmapPlans
}

export interface PinReads {
  needs: (now: Date) => Promise<NeedsModel>
  runway: (now: Date) => Promise<RunwayModel>
  roadmap: (now: Date) => Promise<PlanRoadmapModel>
  finished: (now: Date) => Promise<FinishedInput[]>
}

const FINISHED_LOOKBACK_MS = 24 * 3_600_000

/** The Issues that closed shipped in the last 24 h as `read done` counts them, newest first; a work repo's has no title. */
async function readFinished(sql: SQL, now: Date): Promise<FinishedInput[]> {
  const from = new Date(now.getTime() - FINISHED_LOOKBACK_MS)
  const projects = await loadProjects(sql)
  const closed = await loopReads(sql).digestIssues(from)
  return closed
    .filter((issue) => shipped(issue) && issue.at.getTime() >= from.getTime())
    .flatMap((issue) => {
      const project = projectOf(projects, issue.repo)
      if (!project) return []
      return [
        {
          title: project.work ? REDACTED_TITLE : plain(issue.title, 120),
          at: issue.at,
          redacted: project.work,
        },
      ]
    })
    .sort((a, b) => b.at.getTime() - a.at.getTime())
}

/** `read needs`, `read runway` and `read plan-roadmap` as the read token sees them, for the pin loop. */
export function pinReads(deps: PinReadDeps): PinReads {
  const horizon = async (now: Date) => {
    const [queue, productsFile] = await Promise.all([
      deps.queueReasons().catch(() => null),
      readProductsFile(DEFAULT_PRODUCTS_FILE),
    ])
    return { now, queue, productsFile, seatTable: deps.seatTable }
  }
  return {
    needs: async (now) => {
      const [options, groups] = await Promise.all([horizon(now), readProjectGroups(deps.projectGroupsFile)])
      const needs = await readNeeds(deps.sql, now, {
        longWaitMs: deps.longWaitMs,
        seatTable: deps.seatTable,
        epoch: deps.epoch,
        queue: options.queue,
        roadmap: { plans: deps.roadmapPlans, groups, productsFile: options.productsFile },
      })
      // the board names no matter he put off
      return needsModel(
        { ...needs, items: needs.items.filter((item) => !needs.resting.has(item.id)) },
        { redact: true },
      )
    },
    runway: async (now) => readRunway(deps.sql, { ...(await horizon(now)), redact: true }),
    roadmap: async (now) => readPlanRoadmap(deps.sql, { ...(await horizon(now)), slate: slateOf }),
    finished: (now) => readFinished(deps.sql, now),
  }
}
