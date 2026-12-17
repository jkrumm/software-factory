import type { NeedsModel, PlanRoadmapModel, RunwayModel } from '@software-factory/contract'
import type { SQL } from 'bun'
import { slateOf } from './app/planning-slate.ts'
import { DEFAULT_PRODUCTS_FILE } from './api/read-roadmap.ts'
import { readNeeds, needsModel } from './read/needs.ts'
import type { QueueReasons } from './read/flow.ts'
import { readPlanRoadmap } from './read/plan-roadmap.ts'
import { readProjectGroups } from './read/project-groups.ts'
import { readProductsFile, type RoadmapPlans } from './read/roadmap.ts'
import { readRunway } from './read/runway.ts'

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
      return needsModel(needs, { redact: true })
    },
    runway: async (now) => readRunway(deps.sql, { ...(await horizon(now)), redact: true }),
    roadmap: async (now) => readPlanRoadmap(deps.sql, { ...(await horizon(now)), slate: slateOf }),
  }
}
