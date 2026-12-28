import type { EventId, IssueId } from './ids.ts'
import type { Key } from './keys.ts'

/**
 * Who caused an event: the owner, the owner's delegate agent (the orchestrator), Hermes acting with the owner's rights
 * (`owner:hermes`), a lead, the factory's own code, one of its loops that act on judgment (the steward, the judge, the plan
 * steward), or a member of a team (`team:<name>`, one actor per member, not one per shift). A member's acts and Hermes's are
 * neither the owner's nor the orchestrator's: the owner-act counts do not read them.
 */
export const ACTORS = [
  'owner',
  'orchestrator',
  'owner:hermes',
  'lead',
  'factory',
  'steward',
  'judge',
  'plan-steward',
  'team:queue-manager',
  'team:basalt-maintainer',
  'team:production-analyst',
  'team:throughput-manager',
] as const

/** The agent of a chat (`factory.threads`) acting on the factory: `thread:<number>`, never the owner's act. */
export type ThreadActor = `thread:${number}`
export const threadActor = (thread: number): ThreadActor => `thread:${thread}`
export const isThreadActor = (actor: string): actor is ThreadActor => /^thread:[0-9]+$/.test(actor)

/** The repo of an `agent:<repo>` source, or undefined for any other. */
export const agentRepoOf = (source: string): string | undefined => /^agent:(.+)$/.exec(source)?.[1]

/** The start the server gives the reason of a pause a chat's agent set on the owner's message: `message <n>: `. */
export const ORDERED_PAUSE = /^message ([1-9][0-9]*): /
/** Every such start a reason carries, to take from words only the agent wrote. */
export const PAUSE_CLAIMS = /^(?:message [1-9][0-9]*: )+/
/** A planning commit's own act on an Issue a row filed: `plan:<commit>`, beside the closed list (`PLAN_SENDS`). */
export type PlanActor = `plan:${string}`
export const planActor = (commit: string): PlanActor => `plan:${commit}`
export const isPlanActor = (actor: string): actor is PlanActor => /^plan:[0-9a-zA-Z]+$/.test(actor)
export type Actor = (typeof ACTORS)[number] | PlanActor | ThreadActor

/** The factory's own code and its loops: what they do to an Issue is no person's act or words. */
export const LOOP_ACTORS = ['factory', 'steward', 'judge', 'plan-steward'] as const satisfies readonly Actor[]

/**
 * The Production Analyst's actor. Its acts are the telemetry-review loop's filings into a product's upkeep plan: no tab and
 * no token, so it is no `MEMBER_NAMES` entry.
 */
export const PRODUCTION_ANALYST = 'team:production-analyst' satisfies Actor

/**
 * The principals the routes resolve an owner-rights call to: the owner himself, his delegate agent and Hermes (`owner:hermes`,
 * the `hermes` caller), each under its own name in the log.
 */
export type OwnerActor = Extract<Actor, 'owner' | 'orchestrator' | 'owner:hermes'>

/**
 * The members of the teams, by name. Each acts as `team:<name>` and calls the API with a token derived for it
 * (`kernel/member-token.ts`); a name not in ACTORS fails `memberActor` at compile time.
 */
export const MEMBER_NAMES = ['queue-manager', 'basalt-maintainer', 'throughput-manager'] as const
export type MemberName = (typeof MEMBER_NAMES)[number]
export type MemberActor = Extract<Actor, `team:${MemberName}`>
export const memberActor = (name: MemberName): MemberActor => `team:${name}` as const
/** The terminal key of a member's tab: its label `factory.key`, its `FACTORY_SESSION` and its `USAGE_LANE`. */
export const memberKey = (member: MemberName): string => `team-${member}`
/** The role row a member runs on (`config/roles.json`), its session's `FACTORY_ROLE`. */
export const memberRole = (member: MemberName): string => `member-${member}`
const isMemberName = (name: string): name is MemberName => (MEMBER_NAMES as readonly string[]).includes(name)
export const isMemberActor = (actor: string): actor is MemberActor =>
  actor.startsWith('team:') && isMemberName(actor.slice('team:'.length))

/** Who a collaborative verb is recorded as: the owner, his delegate, a member or a chat's agent under its own actor. */
export type CollabActor = OwnerActor | MemberActor | ThreadActor

/**
 * One fact about an Issue, as it is stored. Facts are stored, state is derived: the Issue is what its events made it.
 * Every domain records its facts on an Issue in this shape.
 */
export interface EventEnvelope<K extends string = string, P = unknown> {
  id: EventId
  issueId: IssueId
  /** deterministic: the same event sent twice has the same key, and the second is a no-op */
  key: Key
  kind: K
  payload: P
  actor: Actor
  at: Date
  /** the Issue version this event produced; null for an event that was refused or ignored */
  version: number | null
  /** the event that led to this one, when another event did */
  causation: EventId | null
}
