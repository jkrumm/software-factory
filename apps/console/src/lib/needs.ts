import {
  type DecisionClass,
  INTAKE_KINDS,
  type NeedItem,
  type NeedKind,
  type NeedsModel,
  type OwnerLoad,
  type SetByYou,
  YOURS_KINDS,
} from '@software-factory/contract'
import { plainExcerpt } from './plain.ts'

/** The owner's two load figures in words; a figure with nothing under it says so, never a zero. */
export function loadWords(load: OwnerLoad): { acts: string; neededHim: string; errands: string } {
  const { per100, neededHim, shipped } = load.ownerActs
  return {
    acts: per100 === null ? 'nothing shipped' : per100.toFixed(1),
    neededHim:
      neededHim === null ? `${shipped} shipped` : `${(neededHim * 100).toFixed(1)}% of ${shipped} shipped needed you`,
    errands: load.errandsReached.perDay.toFixed(1),
  }
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const plural = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? '' : 's'}`

/** A span in plain words, rounded down: "5 minutes", "2 hours", "3 days"; under a minute, "under a minute". */
export function spanWords(ms: number): string {
  if (ms < MINUTE) return 'under a minute'
  if (ms < HOUR) return plural(Math.floor(ms / MINUTE), 'minute')
  if (ms < DAY) return plural(Math.floor(ms / HOUR), 'hour')
  return plural(Math.floor(ms / DAY), 'day')
}

/** How long an item has been open: "Open 2 hours". */
export const waitingWords = (ageMs: number): string => `Open ${spanWords(ageMs)}`

/** When the factory takes the default, relative to `now`: "in 40 minutes", or "at the next pass" once due. */
export function defaultWhen(defaultAt: string, now: number): string {
  const left = Date.parse(defaultAt) - now
  return left <= 0 ? 'at the next pass' : `in ${spanWords(left)}`
}

/** The words of a Decision's class on the card: why the choice is the owner's (the field is called class; no screen says it). */
export const DECISION_CLASS_LABEL: Record<DecisionClass, string> = {
  direction: 'Product direction',
  look: 'A look you have not seen',
  own_surface: 'A surface of your own',
  spend: 'Spend',
  security: 'Who is trusted',
  people: "Other people's data",
  irreversible: 'Cannot be undone',
  owner_fact: 'Only you know',
}

/** The mark on the option taken with no answer: "Taken on silence in 7 hours", or "at the next pass" once due. */
export const silenceWords = (defaultAt: string, now: number): string =>
  `Taken on silence ${defaultWhen(defaultAt, now)}`

/** The default on its option's card, the time first: "In 7 hours, if nobody answers: The lead waits." */
export function defaultLine(consequence: string, defaultAt: string, now: number): string {
  const when = defaultWhen(defaultAt, now)
  return `${when.charAt(0).toUpperCase()}${when.slice(1)}, if nobody answers: ${consequence}`
}

/** An age as one phrase everywhere: "3 hours ago", or "just now" under a minute. */
export function agoWords(ms: number): string {
  const span = spanWords(Math.max(0, ms))
  return span === 'under a minute' ? 'just now' : `${span} ago`
}

/** How long an item has been there, in the verb of its kind: "Open 2 hours", "Raised 2 hours ago", "Received just now". */
export function metaParts(item: Pick<NeedItem, 'kind' | 'ageMs'>): {
  lead: 'Open' | 'Raised' | 'Received' | 'Held'
  age: string
} {
  if (item.kind === 'long_wait') return { lead: 'Held', age: spanWords(item.ageMs) }
  if (item.kind === 'errand') return { lead: 'Raised', age: agoWords(item.ageMs) }
  if (item.kind === 'held_signal') return { lead: 'Received', age: agoWords(item.ageMs) }
  return { lead: 'Open', age: spanWords(item.ageMs) }
}

/** `metaParts` as one phrase. */
export function metaWords(item: Pick<NeedItem, 'kind' | 'ageMs'>): string {
  const { lead, age } = metaParts(item)
  return `${lead} ${age}`
}

/** Where an item comes from, as a word: the repo; "Monitors" for a monitor no repo hears; "Requests" for an Errand no Issue raised; "App feedback" for outside text that names none. */
export const originOf = (
  item: Pick<NeedItem, 'repo'> & Partial<Pick<NeedItem, 'kind' | 'source' | 'unrouted'>>,
): string =>
  item.repo ??
  (item.unrouted ? 'Monitors' : item.kind === 'errand' && item.source != null ? 'Requests' : 'App feedback')

/** The project filter's value and the chip's word: the repo, or "App feedback" for an item that names none. */
export const projectOf = originOf

/** The collapsed card's summary line, or null when it only repeats the title or the Issue's title. */
export function summaryLine(item: Pick<NeedItem, 'title' | 'summary'>, issueTitle: string | null): string | null {
  const summary = item.summary.trim().toLowerCase()
  if (summary === '' || summary === item.title.trim().toLowerCase()) return null
  if (summary === issueTitle?.trim().toLowerCase()) return null
  return plainExcerpt(item.summary) || null
}

/** The Issue page's route parameter of an item's `issue_<n>`: the number. */
export const issueNumber = (ref: string): string => ref.replace(/^issue_/, '')

/** The Issues besides the raiser that wait on an Errand: "Issue 1333", "Issues 1333 and 1335", "Issues 1333, 1335 and 1340". */
export function alsoWaiting(item: Pick<NeedItem, 'joined' | 'joinedIssues'>): string {
  const numbers = item.joinedIssues.map(issueNumber)
  if (numbers.length === 0) return `${item.joined} more Issue${item.joined === 1 ? '' : 's'}`
  const last = numbers[numbers.length - 1]
  const list = numbers.length === 1 ? last : `${numbers.slice(0, -1).join(', ')} and ${last}`
  return `Issue${numbers.length === 1 ? '' : 's'} ${list}`
}

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

const both = (issues: number, rows: number): string =>
  [
    ...(issues > 0 ? [count(issues, 'Issue', 'Issues')] : []),
    ...(rows > 0 ? [count(rows, 'plan row', 'plan rows')] : []),
  ].join(' and ')

/**
 * What an item holds, for its card: "Holds 3 Issues and 5 plan rows", and what went ahead without the answer: "2 Issues
 * went ahead without your answer". Null for a part with nothing in it.
 */
export function holdsWords(item: Pick<NeedItem, 'holds'>): { holds: string | null; wentAhead: string | null } {
  const { issues, rows, wentAhead } = item.holds
  const held = both(issues.length, rows)
  const ahead = both(wentAhead.issues.length, wentAhead.rows)
  return {
    holds: held === '' ? null : `Holds ${held}`,
    wentAhead: ahead === '' ? null : `${ahead} went ahead without your answer`,
  }
}

/** What a Decision is, in one line for the card that opens it. */
export function decisionParts(
  project: string,
  issueTitle: string | null,
): { before: string; issue: string | null; after: string } {
  const after = ': the lead hears your answer as a note and carries on'
  const before = `A decision for you from the lead of ${project}`
  return issueTitle ? { before: `${before}, Issue `, issue: issueTitle, after } : { before, issue: null, after }
}

const among = (kinds: readonly NeedKind[], item: Pick<NeedItem, 'kind'>): boolean => kinds.includes(item.kind)
/** The items that are the owner's, in their order. */
export const yoursOf = <T extends Pick<NeedItem, 'kind'>>(items: readonly T[]): T[] =>
  items.filter((item) => among(YOURS_KINDS, item))
/** The items that wait in intake, in their order. */
export const intakeOf = <T extends Pick<NeedItem, 'kind'>>(items: readonly T[]): T[] =>
  items.filter((item) => among(INTAKE_KINDS, item))

/** The page note: how many are the owner's and how many wait in intake, or how much of the list the filters show. */
export const needsNote = (shown: number, counts: NeedsModel['counts'], filtered: boolean): string => {
  if (filtered) return `Showing ${shown} of ${counts.yours + counts.intake}`
  const yours = counts.yours === 1 ? '1 needs you' : `${counts.yours} need you`
  return counts.intake === 0 ? yours : `${yours} \u00b7 ${counts.intake} in intake`
}

/** What he set and since when, as one line: "Paused 2 days ago", "Drain set 5 hours ago". */
export function setWords(setting: Pick<SetByYou, 'kind' | 'state' | 'since'>, now: number): string {
  const when = agoWords(now - Date.parse(setting.since))
  if (setting.kind === 'pause') return `Paused ${when}`
  return `${setting.state === 'pace' ? 'Pace' : 'Drain'} set ${when}`
}

/** The settings the project filter leaves; the whole queue's names no project, so a project filter hides it. */
export const visibleSettings = (settings: readonly SetByYou[], filters: NeedFilters): SetByYou[] =>
  filters.kind ? [] : settings.filter((s) => !filters.project || s.repo === filters.project)

export const KIND_LABEL = {
  decision: 'Decisions',
  review: 'Reviews',
  errand: 'Errands',
  held_signal: 'Quarantined signals',
  long_wait: 'Long waits',
} as const satisfies Record<NeedItem['kind'], string>

export const ARTIFACT_KIND_LABEL: Record<string, string> = {
  concept: 'Concept',
  spec: 'Spec',
  decision: 'Decision',
  report: 'Report',
}

export const VERDICTS = [
  { value: 'looks_good', label: 'Looks good', needsNote: false },
  { value: 'changes', label: 'Changes', needsNote: true },
  { value: 'no_longer_applies', label: 'No longer applies', needsNote: false },
] as const

/** The words an error shows inline: a settled thing says so, anything else says what the API said. */
export function errorWords(status: number | null, detail: string | null): string {
  if (status === 409) return 'Already answered elsewhere'
  if (status === null) return 'Could not reach the factory. Send it again in a moment.'
  return detail ?? 'The factory refused this. Change your answer and send it again.'
}

const norm = (text: string): string => text.trim().toLowerCase()

/** The option a sentence names (its label, ignoring case and spaces), or -1: a recommendation may be a sentence of its own. */
export function optionIndex(options: readonly { label: string }[], sentence: string | null): number {
  if (sentence === null || norm(sentence) === '') return -1
  return options.findIndex((option) => norm(option.label) === norm(sentence))
}

/** An external link the Console may open: only http and https. */
export function httpLink(link: string | null): string | null {
  if (link === null) return null
  try {
    const url = new URL(link)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

export interface NeedFilters {
  kind?: NeedKind
  project?: string
}

/**
 * The items the filters leave, in order. The deep-linked item (`keepId`) stays even when the filters would hide it, so a
 * link to an item always opens it.
 */
export function visibleNeeds(items: readonly NeedItem[], filters: NeedFilters, keepId?: string): NeedItem[] {
  return items.filter(
    (item) =>
      item.id === keepId ||
      ((!filters.kind || item.kind === filters.kind) && (!filters.project || projectOf(item) === filters.project)),
  )
}

/** How many items of each kind, under the project filter alone. */
export function kindCounts(items: readonly NeedItem[], project?: string): Record<NeedKind, number> {
  const counts: Record<NeedKind, number> = { decision: 0, review: 0, errand: 0, held_signal: 0, long_wait: 0 }
  for (const item of items) if (!project || projectOf(item) === project) counts[item.kind] += 1
  return counts
}

/** How many items each project has, under the kind filter alone. */
export function projectCounts(items: readonly NeedItem[], kind?: NeedKind): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const item of items)
    if (!kind || item.kind === kind) counts[projectOf(item)] = (counts[projectOf(item)] ?? 0) + 1
  return counts
}

/** Every project that has an item, sorted; a filter on one that has none is still listed so it can be removed. */
export function projectsOfNeeds(items: readonly NeedItem[], keep?: string): string[] {
  const projects = new Set(items.map(projectOf))
  if (keep) projects.add(keep)
  return [...projects].sort((a, b) => a.localeCompare(b))
}

/** Where the owner's hands must be, in the order a desk is worked through. */
const DESK_HOSTS = ['macbook', 'iphone', 'portal', 'any'] as const satisfies readonly NonNullable<NeedItem['host']>[]
export type DeskHost = (typeof DESK_HOSTS)[number]

const DESK_LABEL: Record<DeskHost, string> = {
  macbook: 'On the MacBook',
  iphone: 'On the iPhone',
  portal: 'In a portal',
  any: 'Anywhere',
}

/** The Errands grouped by where the hands must be (the groups with none are left out), the oldest first inside a group. */
export function deskGroups(items: readonly NeedItem[]): { host: DeskHost; label: string; items: NeedItem[] }[] {
  const errands = items.filter((item) => item.kind === 'errand')
  return DESK_HOSTS.flatMap((host) => {
    const mine = errands.filter((item) => (item.host ?? 'any') === host).toSorted((a, b) => b.ageMs - a.ageMs)
    return mine.length === 0 ? [] : [{ host, label: DESK_LABEL[host], items: mine }]
  })
}

/** What an Errand needs from the owner, in his words. */
export const NEED_LABEL: Record<NonNullable<NeedItem['need']>, string> = {
  secret: 'A secret only you have',
  hands: 'Your hands',
  approval: 'Your yes only',
  place: 'Your MacBook, no secret',
}

/** An approval whose command the server runs on the mini when he presses Approve: no dialog, no MacBook. */
export const isApproval = (item: NeedItem): boolean =>
  item.kind === 'errand' && item.need === 'approval' && item.command !== null

/** The Errands whose command the factory can push to the MacBook as a dialog: the ones the button sends (an approval runs on the mini, a place is pushed on his button only). */
export const macbookCommands = (items: readonly NeedItem[]): number =>
  items.filter(
    (item) => item.kind === 'errand' && item.command !== null && item.host === 'macbook' && !isApproval(item),
  ).length

/** What Approve's answer says: the command is running on the mini now. */
export const approveWords = 'Approved: running on the mini, the Errand closes by its check'

/** What the button's answer says. */
export const pushWords = (reply: { started: boolean }): string =>
  reply.started
    ? 'Pushing to your MacBook: one dialog at a time, oldest first'
    : 'Already pushing: the dialogs of the pass running are the ones you get'

/** The browser tab's title: the count of what waits on the owner, or the page's name alone. */
export const needsTitle = (count: number, desk: boolean): string =>
  `${count > 0 ? `(${count}) ` : ''}${desk ? 'Back at desk' : 'Needs you'} \u00b7 Software Factory`

/** What a done on an Errand says: the server leaves it open when its check still says it is needed. */
export const doneWords = (reply: { errand: { doneAt: string | null; closedKind?: string | null } }): string =>
  reply.errand.doneAt === null
    ? 'Not done: its check says it is still needed'
    : reply.errand.closedKind === 'turned_back'
      ? 'Closed: its command failed twice, the lead is told to correct it'
      : 'Marked done'
