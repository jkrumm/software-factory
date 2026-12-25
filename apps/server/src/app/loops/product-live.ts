import {
  liveByRef,
  liveBySight,
  type LiveState,
  type ProductLiveStore,
  type PublicRefs,
  unknownLive,
} from '../../domains/quality/product-live.ts'
import { filedSource, releaseBumpOf } from '../../domains/basalt/bumps.ts'
import type { PlanningStore } from '../../domains/planning/ports.ts'
import { isWork } from '../../domains/planning/signals.ts'
import { repoTextOf } from '../../domains/planning/sync.ts'
import type { Clock } from '../../kernel/clock.ts'
import { ok } from '../../kernel/result.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'

export interface ProductLiveWiring {
  uow: UnitOfWork<{ planning: PlanningStore; productLive: ProductLiveStore }>
  clock: Clock
  refs: PublicRefs
}

const titleOf = (filed: unknown): string => (filed as { title?: string } | null | undefined)?.title ?? ''

interface ProductLivePass {
  repos: number
  waiting: number
  problems: string[]
}

/**
 * One row per repo that is not a work repo: which change its users have and how many wait behind it. Git runs between the
 * two transactions, never inside one; a repo that cannot answer is stored as not known, with the reason.
 */
export async function productLivePass({ uow, clock, refs }: ProductLiveWiring) {
  const read = await uow.run(async ({ planning, productLive }) =>
    ok({ projects: await planning.projects(), ships: await productLive.ships() }),
  )
  if (!read.ok) return read
  const problems: string[] = []
  let repos = 0
  let waiting = 0
  for (const project of read.value.projects) {
    if (isWork(project)) continue
    const repo = repoTextOf(project)
    // upkeep as the ship reads it (`quality-ship.ts`): a library's own release files its bump with no loop finding
    const ships = read.value.ships
      .filter((s) => s.repo === repo || s.repo === project.name)
      .map((s) => ({ ...s, bump: s.bump || releaseBumpOf(titleOf(s.filed), filedSource(s.filed)) !== null }))
    const asked = project.project.deploy.public
    let state: LiveState
    if (!asked) state = liveBySight(ships)
    else {
      const answer = await refs.read(
        repo,
        asked,
        ships.map((s) => s.sha),
      )
      if (answer.ok) state = liveByRef(ships, answer.value)
      else {
        state = unknownLive(answer.error.detail.slice(0, 300))
        problems.push(`${project.name}: ${answer.error.kind}: ${answer.error.detail}`.slice(0, 300))
      }
    }
    const row = { ...state, repo: project.name, checkedAt: clock.now() }
    const stored = await uow.run(async ({ productLive }) => ok(await productLive.put(row)))
    if (!stored.ok) return stored
    repos += 1
    waiting += state.behind ?? 0
  }
  return ok<ProductLivePass>({ repos, waiting, problems })
}

/** Once an hour: which change each product's users have. */
export const PRODUCT_LIVE_LOOP = declareLoop({
  name: 'product-live',
  fixedMs: 3_600_000,
  // a fetch and two reads per repo that names a public ref
  hangMs: 20 * 60_000,
})

export const productLiveLoop = (wiring: LoopWiring, deps: ProductLiveWiring): LoopSpec =>
  passLoop(wiring, {
    loop: PRODUCT_LIVE_LOOP,
    pass: () => productLivePass(deps),
    problems: (pass) => pass.problems,
    summary: (pass) => `${pass.repos} repos, ${pass.waiting} changes waiting`,
  })
