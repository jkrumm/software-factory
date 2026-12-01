/**
 * A step host: a machine beside the mini that runs declared steps (docs/architecture.md "Steps off the mini"). The list is
 * the owner's setting (`FACTORY_STEP_HOSTS`, else the one entry `FACTORY_STEP_REMOTE_TARGET` and `FACTORY_STEP_REMOTE_PROJECTS` make).
 */
export interface StepHostConfig {
  /** the host's key in every row, reading and view */
  name: string
  /** the ssh target */
  target: string
  /** the docker platform its steps run as; null: the host's own */
  platform: 'linux/amd64' | 'linux/arm64' | null
  /** how many times slower than the mini it is taken to be until its own runs say */
  slowdown: number
  /** the projects whose declared steps it takes (the owner's admission) */
  projects: readonly string[]
  /** the docker endpoint on that host (its `DOCKER_HOST`); null: its default */
  docker: string | null
}

/** The mini's name where a row, a view or a pin names a host. */
export const MINI = 'mini'

/** The entry the two older settings make, and the host of every row written before hosts had names. */
export const LEGACY_HOST = 'vps'

/** The VPS is about 1.7 times slower per step (basalt-ui unit, 701 s against the mini's 412 s p50, 2026-11-17). */
export const DEFAULT_SLOWDOWN = 1.7

/** Names a host may not take: the mini's, and the reasons a placement on the mini is stored with. */
export const RESERVED_HOST_NAMES: readonly string[] = [MINI, 'free', 'no_room', 'not_sooner', 'held']

/** The reasons of a placement that stayed on the mini; every other placement reason is the host the step went to. */
export const MINI_PLACEMENT_REASONS: readonly string[] = ['free', 'no_room', 'not_sooner', 'held']

/** A host as a sentence names it. */
export const hostLabel = (name: string): string => (name === LEGACY_HOST ? 'the VPS' : name)

/** Whether a stored or asked-for host is off the mini (null and `mini` are the mini). */
export const isStepHost = (host: string | null | undefined): host is string => host != null && host !== MINI
