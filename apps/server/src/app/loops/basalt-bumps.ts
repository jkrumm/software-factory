import {
  BUMP_FINDER,
  bumpKey,
  bumpSheet,
  type BumpSheet,
  type Claim,
  libraryProject,
  planBumps,
  type ReleaseNotes,
} from '../../domains/basalt/bumps.ts'
import { dayOf, type DriftParts, type Library } from '../../domains/basalt/drift.ts'
import type { BumpSources } from '../../domains/basalt/ports.ts'
import type { FinderIssue } from '../../domains/improve/finders.ts'
import type { Clock } from '../../kernel/clock.ts'
import { key } from '../../kernel/keys.ts'
import type { PortError, Result } from '../../kernel/result.ts'
import type { OpenBasaltIssue } from '../../read/basalt-issues.ts'

export interface BumpDeps {
  clock: Clock
  sources: BumpSources
  /** every Issue the finder filed, with the targets it carries as its keys; `outcome` null while it is open */
  filed(): Promise<Result<FinderIssue[], PortError>>
  /** by consumer, when a basalt-ui target was last recorded on one of its bumps */
  uiBumped(): Promise<Result<Record<string, Date>, PortError>>
  /** `filed` false: the key was filed before; `open` is then whether that Issue still takes work */
  file(
    input: BumpSheet & { repo: string; key: string },
  ): Promise<Result<{ issue: string; filed: boolean; open: boolean }, PortError>>
  amend(input: BumpSheet & { issue: string; call: string; reason: string }): Promise<Result<void, PortError>>
  /** one ledger row per target; a repeat is a no-op */
  record(input: { issue: string; project: string; keys: string[] }): Promise<Result<void, PortError>>
}

export interface BumpPass {
  filed: string[]
  amended: string[]
  /** behind, but a bump filed by hand is open: no second one */
  held: string[]
  /** consumers a major behind (the Maintainer's weekly Decision batch reads `planBumps` of the stored parts) */
  majors: number
  problems: string[]
}

const NO_BUMPS: BumpPass = { filed: [], amended: [], held: [], majors: 0, problems: [] }

/** The request key of the loop's filing for a consumer on a day. */
const filingKey = (project: string, day: string): string => `${BUMP_FINDER}:${project}:${day}`

/** basalt-ui goes into a consumer's bump at most once in this long (the owner, 25 December 2026). */
const UI_GAP_MS = 7 * 24 * 3_600_000

/** A bump Issue by its title, whoever filed it. */
const BUMP_TITLE = /^bump basalt/i

const why = (what: string, error: PortError): string => `${what}: ${error.kind}: ${error.detail}`.slice(0, 300)

/**
 * One bump Issue per consumer at most a day, to the newest release within its major; basalt-ui at most once a week. An
 * open one of the finder is amended to a newer target and never doubled, but one that waits for the owner holds nothing:
 * a fresh one carries the newest (of basalt-ui, once the week is over). A target an Issue of the finder carried once is
 * not asked again, however it closed. One consumer's failure is a problem of the pass, and the next day asks again.
 */
export async function basaltBumpPass(
  deps: BumpDeps,
  input: {
    /** `paused`: no bump is filed there; its library still reads for the others */
    projects: readonly { name: string; repo: string; paused?: boolean }[]
    parts: Pick<DriftParts, 'npm' | 'pins'>
    open: readonly OpenBasaltIssue[]
    /** the words of the consumers' open plan rows */
    rows?: readonly Claim[]
  },
): Promise<BumpPass> {
  const { bumps: behindAll, majors } = planBumps(input.parts)
  const pass: BumpPass = { ...NO_BUMPS, filed: [], amended: [], held: [], problems: [], majors: majors.length }
  if (behindAll.length === 0) return pass
  const ledger = await deps.filed()
  if (!ledger.ok) return { ...pass, problems: [why('bump ledger', ledger.error)] }
  const uiBumped = await deps.uiBumped()
  if (!uiBumped.ok) return { ...pass, problems: [why('basalt-ui bump ledger', uiBumped.error)] }
  const day = dayOf(deps.clock.now())
  const repoOf = new Map(input.projects.map((p) => [p.name, p.repo]))
  const paused = new Set(input.projects.filter((p) => p.paused).map((p) => p.name))
  const releases = new Map<string, Result<ReleaseNotes, PortError>>()
  const ours = new Set(ledger.value.map((i) => i.issue))
  // what waits for the owner is neither amended nor holds the consumer: he may be long, and over something else
  const parked = new Set(input.open.filter((i) => i.waitingOnOwner).map((i) => i.id))
  // a plan row that already moves a pin that far: that step is no bump (an open bump Issue holds the consumer below)
  const { bumps } = planBumps(input.parts, input.rows)

  for (let behind of bumps) {
    const { project } = behind
    const repo = repoOf.get(project)
    if (!repo || paused.has(project)) continue
    const mine = ledger.value.filter((i) => i.repo === project)
    const asked = new Set(mine.flatMap((i) => i.keys))
    if (behind.steps.every((s) => asked.has(bumpKey(s.library, s.to)))) continue
    const mineOpen = mine
      .filter((i) => i.outcome === null && !parked.has(i.issue))
      .sort((a, b) => b.filedAt.getTime() - a.filedAt.getTime())[0]
    let open = mineOpen?.issue
    if (!open) {
      const other = input.open.find(
        (i) => i.project === project && !ours.has(i.id) && !parked.has(i.id) && BUMP_TITLE.test(i.title),
      )
      // the loop's own filing whose ledger row was lost is taken back; a bump filed by hand holds the consumer
      if (other && !other.filedKey?.startsWith(key('request', filingKey(project, '')))) {
        pass.held.push(project)
        continue
      }
      open = other?.id
    }
    // shipped and watched: its lead is done with the pins, the newer release is the next day's Issue
    if (open && input.open.find((i) => i.id === open)?.state === 'watching') continue
    // only what no Issue carried before, and what the open one stands for already
    const own = new Set(mineOpen?.keys)
    // by the local day, so a pass a few seconds earlier than the filing's does not add a day. An open Issue that
    // already carries basalt-ui is brought up to date: that is the same bump
    const gapFrom = dayOf(new Date(deps.clock.now().getTime() - UI_GAP_MS))
    const carriesUi = (keys: readonly string[]) => keys.some((k) => k.startsWith(bumpKey('basalt-ui', '')))
    const lastUi = uiBumped.value[project]
    const uiHeld = !carriesUi([...own]) && lastUi !== undefined && dayOf(lastUi) > gapFrom
    behind = {
      project,
      steps: behind.steps.filter(
        (s) =>
          !(uiHeld && s.library === 'basalt-ui') &&
          (!asked.has(bumpKey(s.library, s.to)) || own.has(bumpKey(s.library, s.to))),
      ),
    }
    if (behind.steps.length === 0) continue
    const keys = behind.steps.map((s) => bumpKey(s.library, s.to))

    const notes = new Map<Library, ReleaseNotes>()
    for (const step of behind.steps) {
      const library = repoOf.get(libraryProject(step.library))
      if (!library) {
        pass.problems.push(`${project}: ${step.library} has no project to read its notes from`)
        break
      }
      const id = `${step.library}@${step.to}`
      const read = releases.get(id) ?? (await deps.sources.release(library, step.library, step.to))
      releases.set(id, read)
      if (!read.ok) {
        pass.problems.push(why(`${project}: notes of ${id}`, read.error))
        break
      }
      notes.set(step.library, read.value)
    }
    if (notes.size < behind.steps.length) continue
    const profiles = await deps.sources.profiles(repo)
    if (!profiles.ok) {
      pass.problems.push(why(`${project}: profiles`, profiles.error))
      continue
    }
    let sheet: BumpSheet
    try {
      sheet = bumpSheet(behind, notes, profiles.value)
    } catch (error) {
      pass.problems.push(`${project}: migration rows not readable: ${String(error)}`.slice(0, 300))
      continue
    }

    let issue: string
    if (open) {
      const amended = await deps.amend({
        ...sheet,
        issue: open,
        call: `${BUMP_FINDER} ${keys.join(' ')}`,
        reason: 'a newer release is on npm',
      })
      if (!amended.ok) {
        pass.problems.push(why(`${project}: amend of ${open}`, amended.error))
        continue
      }
      issue = open
      pass.amended.push(project)
    } else {
      const filed = await deps.file({ ...sheet, repo, key: filingKey(project, day) })
      if (!filed.ok) {
        pass.problems.push(why(`${project}: filing`, filed.error))
        continue
      }
      // today's Issue is closed or waits for the owner: one a day, the newer target waits for tomorrow
      if (!filed.value.filed && (!filed.value.open || parked.has(filed.value.issue))) continue
      issue = filed.value.issue
      if (filed.value.filed) pass.filed.push(project)
    }
    const recorded = await deps.record({ issue, project, keys })
    if (!recorded.ok) pass.problems.push(why(`${project}: ledger of ${issue}`, recorded.error))
  }
  return pass
}
