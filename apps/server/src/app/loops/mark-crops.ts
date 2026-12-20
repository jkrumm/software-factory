import { join } from 'node:path'
import {
  CROP_FAILED,
  cropUrl,
  isFixedElement,
  markId,
  type CropSide,
  type MarkRecord,
} from '../../domains/marks/mark.ts'
import type { CropCamera, MarkStore } from '../../domains/marks/ports.ts'
import { ok, type PortError, type Result } from '../../kernel/result.ts'
import type { UnitOfWork } from '../unit-of-work.ts'
import { declareLoop, passLoop, type LoopSpec, type LoopWiring } from './runner.ts'

/** Crops one pass takes: a crop that runs into every time limit takes about 5 minutes, well inside the hang limit. */
const PER_PASS = 3

export interface MarkCropsDeps {
  uow: UnitOfWork<{ marks: MarkStore }>
  camera: CropCamera
  /** the crops' folder: `<dir>/<repo>/mark_<n>-before|after.png` */
  dir: string
  /** aborted when the server drains: no further crop is started */
  signal: AbortSignal
}

export interface MarkCropsPass {
  taken: number
  /** one line per crop that failed this pass */
  failed: string[]
}

async function take(deps: MarkCropsDeps, mark: MarkRecord, side: CropSide): Promise<Result<string | null, PortError>> {
  // the try is committed before the browser runs, so a crop that takes the server down is not tried forever
  const claimed = await deps.uow.run(async ({ marks }) => ok(await marks.claimCrop(mark.n, side)))
  if (!claimed.ok) return claimed
  if (!claimed.value) return ok(null)
  const out = join(deps.dir, mark.repo, `${markId(mark.n)}-${side}.png`)
  const shot = await deps.camera.crop({
    mark: markId(mark.n),
    url: cropUrl(mark),
    selector: mark.elementPath,
    box: mark.boundingBox,
    fixed: isFixedElement(mark),
    viewport: mark.viewport,
    out,
  })
  const value = shot.ok ? out : `${CROP_FAILED}${shot.error.detail}`
  const recorded = await deps.uow.run(async ({ marks }) => ok(await marks.setCrop(mark.n, { [side]: value })))
  if (!recorded.ok) return recorded
  return ok(shot.ok ? null : `${markId(mark.n)} ${side}: ${shot.error.detail}`)
}

/**
 * One pass: the crops still owed (`MarkStore.cropsOwed`), each claimed, taken outside any transaction and recorded. A
 * failed one is owed again until its third try; it blocks no reply, ship or close.
 */
export async function markCropsPass(deps: MarkCropsDeps): Promise<Result<MarkCropsPass, PortError>> {
  const owed = await deps.uow.run(async ({ marks }) => ok(await marks.cropsOwed(PER_PASS)))
  if (!owed.ok) return owed
  const pass: MarkCropsPass = { taken: 0, failed: [] }
  for (const { mark, side } of owed.value) {
    if (deps.signal.aborted) break
    const done = await take(deps, mark, side)
    if (!done.ok) return done
    if (done.value === null) pass.taken += 1
    else pass.failed.push(done.value)
  }
  return ok(pass)
}

export const MARK_CROPS_LOOP = declareLoop({ name: 'mark-crops', fixedMs: 30_000 })

/** The screenshots of the owner's marks: the element as he marked it, and after its fix reached the default branch. */
export const markCropsLoop = (wiring: LoopWiring, deps: MarkCropsDeps): LoopSpec =>
  passLoop(wiring, {
    loop: MARK_CROPS_LOOP,
    pass: () => markCropsPass(deps),
    active: (p) => p.taken + p.failed.length > 0,
    problems: (p) => p.failed,
    summary: (p) => `${p.taken} taken, ${p.failed.length} failed`,
  })
