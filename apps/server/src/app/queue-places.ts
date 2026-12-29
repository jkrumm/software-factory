import { whenWords } from '@software-factory/contract'
import {
  EVERY_PROJECT,
  type LendSwitch,
  placesChangeKey,
  type PlacesOverride,
  PLACES_UNTIL_MAX_MS,
} from '../domains/capacity/places-override.ts'
import { placesOf } from '../kernel/places.ts'
import type { OwnerActor } from '../kernel/events.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import type { PlanningDeps } from './planning-deps.ts'

const oneLine = (words: string | null): string | null => words?.replace(/\s+/g, ' ').trim() || null

/** The end of an override: needed, after `now` and at most 14 days ahead; a refusal names the command that works. */
function overrideEnd(until: string | null, command: string, now: Date): Result<Date, PortError> {
  const example = new Date(now.getTime() + 86_400_000).toISOString()
  const at = until === null ? null : new Date(until)
  const flaw =
    at === null
      ? 'an override always has an end'
      : Number.isNaN(at.getTime())
        ? 'until must be an ISO time'
        : at.getTime() <= now.getTime()
          ? 'until must be in the future'
          : at.getTime() - now.getTime() > PLACES_UNTIL_MAX_MS
            ? 'until must be at most 14 days ahead'
            : null
  return flaw === null && at ? ok(at) : err(portError('refused', `${flaw}: ${command} --until ${example}`))
}

export interface PlacesWritten {
  project: string
  /** null: the project has none */
  override: PlacesOverride | null
  /** false: nothing changed */
  stored: boolean
  notice: string | null
}

const DAY_MS = 86_400_000

/**
 * Sets the project's places until a time, in place of its `leads:` and of its places count, and records the change of
 * kind order; an override before it ends. Where the places count of its merge window was the lower one, the answer says
 * what the line waited today. It lifts no lane, no date and no rule of the host.
 */
export async function setPlaces(
  deps: PlanningDeps,
  input: { project: string; places: number; until: string | null; why: string | null; by: OwnerActor },
): Promise<Result<PlacesWritten, PortError>> {
  const now = deps.clock.now()
  const command = `factory queue places ${input.places} --project ${input.project}`
  const end = overrideEnd(input.until, command, now)
  if (!end.ok) return end
  return deps.uow.run(async (stores) => {
    await stores.capacity.lock()
    const stored = (await stores.planning.projects()).find((p) => p.name === input.project)
    if (!stored) return err(portError('refused', `no project named ${input.project}`))
    const before = (await stores.capacity.placeOverrides()).get(input.project)
    // replaced: its change ends now, or at its own end where that had passed
    if (before) {
      const ended = before.until < now ? before.until : now
      await stores.changes.end(placesChangeKey(input.project, before), ended, null)
    }
    const override: PlacesOverride = {
      places: input.places,
      until: end.value,
      by: input.by,
      why: oneLine(input.why),
      at: now,
    }
    await stores.capacity.savePlaceOverride(input.project, override)
    const why = override.why ? `, ${override.why}` : ''
    await stores.changes.insert({
      key: placesChangeKey(input.project, override),
      at: now,
      what: `queue places: ${input.project} ${input.places} until ${whenWords(override.until)}${why}`,
      project: input.project,
      issue: null,
      ref: null,
      by: input.by,
      figure: '',
      limit: null,
      before: null,
      source: 'queue places',
      kind: 'order',
    })
    const count = placesOf(stored.project, (await stores.capacity.places()).get(input.project))
    let notice: string | null = null
    if (count !== null && count < stored.project.leads && count < input.places) {
      const { waitMinutes, merges } = await stores.capacity.mergeFigures(
        input.project,
        new Date(now.getTime() - DAY_MS),
      )
      const waited =
        waitMinutes === null
          ? 'no merge was measured in 24 hours'
          : `${merges} merge(s) of the last 24 hours waited ${Math.round(waitMinutes * 10) / 10} min in the median`
      notice = `the merge window had held ${input.project} at ${count} places; ${waited}`
    }
    return ok({ project: input.project, override, stored: true, notice })
  })
}

/** Takes the project's override back; its change reads taken back. */
export async function clearPlaces(
  deps: PlanningDeps,
  input: { project: string },
): Promise<Result<PlacesWritten, PortError>> {
  const now = deps.clock.now()
  return deps.uow.run(async ({ capacity, changes }) => {
    await capacity.lock()
    const before = (await capacity.placeOverrides()).get(input.project)
    if (before) {
      const running = before.until > now
      await changes.end(
        placesChangeKey(input.project, before),
        running ? now : before.until,
        running ? 'taken back' : null,
      )
      await capacity.dropPlaceOverride(input.project)
    }
    return ok({ project: input.project, override: null, stored: before !== undefined, notice: null })
  })
}

export interface LendWritten extends LendSwitch {
  /** null: every project's switch */
  project: string | null
}

/**
 * Turns lending on or off, for one project or (`project` null) all of them, which also drops each project's own switch.
 * Off stops the next lent place; a lead that has one finishes.
 */
export async function setLending(
  deps: PlanningDeps,
  input: { project: string | null; on: boolean; why: string | null; by: OwnerActor },
): Promise<Result<LendWritten, PortError>> {
  const set: LendSwitch = { on: input.on, by: input.by, why: oneLine(input.why), at: deps.clock.now() }
  return deps.uow.run(async ({ capacity }) => {
    await capacity.lock()
    await capacity.setLendSwitch(input.project ?? EVERY_PROJECT, set)
    return ok({ ...set, project: input.project })
  })
}
