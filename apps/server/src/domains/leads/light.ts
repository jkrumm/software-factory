import {
  hygieneFinder,
  layoutWork,
  lightChecklist,
  type OpenWhen,
  outOfScope,
  STRONG_ROLE,
  textFacts,
} from '@software-factory/contract'

export { hygieneFinder, outOfScope, STRONG_ROLE }
// The light seat: mechanical, well-specified work with a check that proves it (every hygiene finding but telemetry-lint, whatever its size)
// starts on the cheap seat (the role table's
// `light` row) instead of the `lead` row. modelpick's table of 2026-11-16 put haiku at high effort level with sonnet at
// medium (29.9 against 30.8) at a fifth of its cost, and 12 points under sonnet at high: right for work a rule can name,
// not as the default lead. Two things a rule can name the light seat does not carry (NL101): layout on a screen, and the
// telemetry-lint probe, whose fix is read from live telemetry. A light lead that struggles is moved up once: the next lead starts on the lead row.

/** The role table's rows a lead starts on. */
export const LEAD_ROLE = 'lead'
export const LIGHT_ROLE = 'light'

/**
 * The step a lead's move-up takes, read from the seat its attempt ran on: `light` (a lead the light rule seated, or a
 * filed seat below the lead row that asked for it) ends on the lead row; `lead` (a filed lead-row seat that asked for it,
 * or a lead on the open lead row) ends on the strong row. A move-up always goes to a Claude row, whichever program the lead
 * ran on. Null: the lead is not moved: any other filed seat is the filer's, and a lead that was moved up
 * already runs on a row with no step left.
 */
export type MoveStep = 'light' | 'lead'
export function stepOf(
  ranOn: { role?: string | undefined; rule?: string | undefined; moveUp?: true | undefined } | undefined,
): MoveStep | null {
  if (!ranOn) return null
  if (ranOn.rule) return 'light'
  if (!ranOn.moveUp) return null
  return ranOn.role === LEAD_ROLE || ranOn.role === OPEN_LEAD_ROLE ? 'lead' : 'light'
}

/**
 * Whether a lead's seat is above the light row, so its landing is handed to a light session: no light rule seated it, it
 * came from none of the light rows and it does not run the light row's tier. A light lead keeps its own landing.
 */
export function handsOverLanding(
  ranOn: { role?: string | undefined; rule?: string | undefined; tier: string } | undefined,
  light: { tier: string },
): boolean {
  if (!ranOn || ranOn.rule) return false
  if (ranOn.role === LIGHT_ROLE || ranOn.role === OPEN_LIGHT_ROLE || ranOn.role === LEGACY_OPEN_ROLE) return false
  return ranOn.tier !== light.tier
}

/** What decides whether an Issue with no filed seat starts light. */
export interface LightFacts {
  /** the Issue's kind as triage left it */
  kind: string
  /** triage's size, null when it judged none */
  size: string | null
  /** an owner gate (the checkpoint `gate`): its Spec is the owner's to judge */
  gate: boolean
  /** the key of the hygiene finding that filed it (`links:docs/x.md`, `judgment:stale:docs/y.md`, `probe:readme`), if one did */
  hygieneKey: string | null
  /** a monitor alerted with no door route and the factory filed it home: its fix is a route */
  unroutedMonitor: boolean
  /** a light lead was moved up on it before: never light again */
  movedUp: number
  /** the Issue's title alone, where some words say layout that in a body say something else */
  title: string
  /** the Issue's title, then the text it was filed with (`key: value` lines): the words that keep a `small` off the light seat, and the facts the checklist reads */
  text: string
  /** the facts as the latest amend left them, empty while nobody amended: its keys replace those of `text`, never its words */
  amended: string
  /** the tripwire is met (`judgeLightGate` in the contract package): triage's `small` and a filing that passes the checklist may start light; false while it is not met or not measured */
  tripwire: boolean
}

/** Why the Issue starts light (the rule's name, shown on the Issue), or null when it starts on the lead row. */
export function lightRule(facts: LightFacts): string | null {
  if (facts.movedUp > 0) return null
  // The probe that reads live telemetry: 5 of 12 light leads on it ended blocked (30 days to 2026-12-28, NL101).
  if (facts.hygieneKey !== null && hygieneFinder(facts.hygieneKey) === 'telemetry-lint') return null
  // A hygiene finding comes from a probe, and the same probe turning green proves the fix: it starts light whatever size
  // triage gave it.
  if (facts.hygieneKey !== null) return `hygiene:${hygieneFinder(facts.hygieneKey)}`
  if (facts.kind === 'docs') return 'kind:docs'
  if (facts.unroutedMonitor) return 'alert:route'
  const risky = outOfScope(`${facts.text}\n${facts.amended}`)
  const layout = layoutWork(facts.title, `${facts.text}\n${facts.amended}`)
  if (facts.tripwire && facts.size === 'small' && !facts.gate && !risky && !layout) {
    return 'triage:small'
  }
  // Any size but large, any channel: a filing whose facts pass the light checklist reads as one edit, behind the same tripwire.
  if (facts.tripwire && !layout && !facts.gate && facts.kind !== 'incident' && facts.size !== 'large') {
    const filed = textFacts(facts.text)
    // `scope` also reads the filed facts as they were: an amend that replaces a key does not drop its word.
    const missed = lightChecklist({ ...filed, ...textFacts(facts.amended) })
    if (missed.length === 0 && !lightChecklist(filed).includes('scope')) return 'checklist'
  }
  return null
}

/**
 * The role table's rows of the open seat, one per rung of the role ladder (`light`, `lead`, `strong`): an OpenCode lead on
 * the open model that stands in for the rung's Claude row while the metered credit lasts (`startsOpen`). dotfiles'
 * `lead-tiers.json` maps each row's tier to a gateway row.
 */
export const OPEN_LIGHT_ROLE = 'open-light'
export const OPEN_LEAD_ROLE = 'open-lead'
export const OPEN_STRONG_ROLE = 'open-strong'
/** The light rung's row before the ladder: filed seats and events of before still name it, and it reads as `open-light`. */
const LEGACY_OPEN_ROLE = 'open'
/** The Claude row of the rung a role stands on: an open row's stand-in, any other role itself. */
export function claudeRowOf(role: string): string {
  if (role === OPEN_LIGHT_ROLE || role === LEGACY_OPEN_ROLE) return LIGHT_ROLE
  if (role === OPEN_LEAD_ROLE) return LEAD_ROLE
  return role === OPEN_STRONG_ROLE ? STRONG_ROLE : role
}

/**
 * The row a filed seat names now; null: it names a tier alone. The light rung's row was called `open` before the ladder: a
 * seat filed on it (or on the tier alone) reads as `open-light`.
 */
export function filedRoleOf(seat: { tier: string; role?: string | undefined }): string | null {
  const legacy = seat.role === LEGACY_OPEN_ROLE || (seat.tier === 'open' && !seat.role)
  return legacy ? OPEN_LIGHT_ROLE : (seat.role ?? null)
}

/** A rung of the role ladder: the Claude row it names is what the open row is shown against. */
export type Rung = 'light' | 'lead' | 'strong'
/** OpenCode leads that may run at once: each runs a private server. */
export const OPEN_MAX_LEADS = 2
/**
 * The metered key's rolling 30-day spend, in dollars, from which a light Issue starts on the light row again. The key's cap
 * is 500 dollars (the gateway's wallet line); the rest is for the factory's agw workflows. Constants, not settings.
 */
export const OPEN_SPEND_CEILING_USD = 400
/** A spend snapshot older than this says nothing of the current spend (the gateway's wallet gate reads the same age). */
export const OPEN_SNAPSHOT_MAX_AGE_MS = 48 * 3_600_000

/** What decides whether an Issue the light rule names starts on the open seat instead. */
export interface OpenFacts {
  /** the Issue's project is a work project: its text never goes to an open model */
  work: boolean
  /** the open seat of this rung is shown worse than its Claude row (`readOpenGate`); unmeasured is not */
  gateWorse: boolean
  /** `FACTORY_OPEN_WHEN`; absent: `always` */
  when?: OpenWhen | undefined
  /** every Claude account is closed on its weekly window (`claudeShort`); read only under `claude-short` */
  claudeShort?: boolean | undefined
  /** OpenCode leads running now */
  running: number
  /** the metered key's rolling 30-day spend; null: no snapshot, or a stale one, which reads as no credit */
  spendUsd: number | null
}

/** Whether an Issue starts on the open seat of its rung: every condition holds, else it starts on the Claude row and nothing waits. */
export function startsOpen(facts: OpenFacts): boolean {
  if (facts.work || facts.gateWorse) return false
  if (facts.when === 'claude-short' && facts.claudeShort !== true) return false
  if (facts.running >= OPEN_MAX_LEADS) return false
  return facts.spendUsd !== null && facts.spendUsd < OPEN_SPEND_CEILING_USD
}

/** A light lead's second stall, or its second refused ship, moves it up. */
const MOVE_UP_AFTER = 2

/** What a movable lead's attempt did, read from its events and its ships. */
export interface StruggleFacts {
  /** the step the current attempt's lead can take (`stepOf`), null for a lead that is never moved */
  step: MoveStep | null
  /** its stalls this attempt, a wall not counted: the account's, not the lead's */
  stalls: number
  /** it said it is out of its depth (`issue block --out-of-depth`) */
  outOfDepth: boolean
  /** its ships the gate or the machine refused this attempt */
  shipRefusals: number
  /** the watch that just regressed, or null */
  regressedWatch: number | null
}

/**
 * Why a movable lead is moved up now, or null: it keeps working. A lead on any other seat is never moved. The words are
 * read back by `moveSignOf` (the seats read): the light step's are as they always were, the lead row's say `the lead`.
 */
export function moveUpWhy(facts: StruggleFacts): string | null {
  if (!facts.step) return null
  const who = facts.step === 'light' ? 'the light lead' : 'the lead'
  if (facts.outOfDepth) return `${who} said the work is beyond its seat`
  if (facts.regressedWatch === 1) return `${who}’s change regressed on its first watch`
  if (facts.stalls >= MOVE_UP_AFTER) return `${who} stalled ${facts.stalls} times`
  if (facts.shipRefusals >= MOVE_UP_AFTER) return `${who}’s ship was refused ${facts.shipRefusals} times`
  return null
}

/**
 * How long the factory waits for a leaving lead's handover, from the moment it asked: a lead that is gone ends the wait at
 * once, and one that does not answer leaves its last words. It bounds the factory's own wait, not the lead (the stall rule
 * is the only liveness rule a lead has).
 */
export const HANDOVER_WAIT_MS = 10 * 60_000
/**
 * A turn that began this long before the note was marked typed still counts as the lead's answer to it: the hook of the turn
 * and the factory's stamp of the typing come from two processes.
 */
export const HANDOVER_TURN_GRACE_MS = 2_000
