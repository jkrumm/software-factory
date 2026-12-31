import { DECISION_LIMITS } from '@software-factory/contract'
import { nextMorning, OWNER_DAY_HOUR } from '../../kernel/clock.ts'
import { type Key, key } from '../../kernel/keys.ts'

/** What a page carries: a checkpoint (NL20), or the away letter, the one text that replaces the pages while he is away. Work the factory settles never pages. */
const PAGE_KINDS = ['decision', 'review', 'errand', 'letter'] as const
export type PageKind = (typeof PAGE_KINDS)[number]

/** A message on the owner's line, finished text: the factory calls no model for it. */
export interface Page {
  key: Key
  kind: PageKind
  /** the Decision, artifact or Errand it is about; the letter's date */
  checkpoint: string
  /** the Issue it is about; empty on the away letter */
  issueId: string
  title: string
  body: string
  /** where the checkpoint is answered */
  link: string
  /** the answers the message itself can give, one button each; empty when it is answered at the link only */
  actions: PageAction[]
}

/** What the line itself needs of a message: a page, or the daily letter (`app/loops/letter.ts`). */
export type Message = Pick<Page, 'title' | 'body' | 'link' | 'actions'> & {
  kind: PageKind
  /** what it is about; the daily letter has none */
  checkpoint?: string
}

/** A button on a message: a JSON `POST` of `body` to `url`. */
export interface PageAction {
  label: string
  url: string
  body: string
}

/** The most buttons one message carries (ntfy's limit). */
const MAX_ACTIONS = 3

/** The owner's quiet hours, in the host's local time: from this hour until `OWNER_DAY_HOUR`. */
const QUIET_FROM = 23

/** Whether a page waits: from 23:00 to 07:00 local only an incident's goes out. */
/** The host-local instant the quiet hours last began, at or before `at`. */
export const quietStart = (at: Date): Date =>
  new Date(at.getFullYear(), at.getMonth(), at.getDate() - (at.getHours() < QUIET_FROM ? 1 : 0), QUIET_FROM)

export const isQuiet = (at: Date): boolean => at.getHours() >= QUIET_FROM || at.getHours() < OWNER_DAY_HOUR

/** A Decision pages once, however often its steps replay. */
export const decisionPageKey = (decision: string): Key => key('page', 'decision', decision)
/** The away letter of a date goes once: the key is the date, in the record's time zone. */
export const letterPageKey = (day: string): Key => key('page', 'letter', day)
/** A revision pages once; a revised artifact is a new revision and pages again. */
export const reviewPageKey = (artifact: string, revision: number): Key => key('page', 'review', artifact, revision)
const errandPageKey = (errand: string): Key => key('page', 'errand', errand)

/** The Console's page for a checkpoint. `base` is a setting until the Console exists. */
export const deepLink = (base: string, checkpoint: string): string =>
  `${base.replace(/\/+$/, '')}/yours?item=${encodeURIComponent(checkpoint)}`

/** The Console listener's write that answers a Decision: what a button on its page posts to. */
export const answerLink = (base: string, decision: string): string =>
  `${base.replace(/\/+$/, '')}/v1/decisions/${encodeURIComponent(decision)}/answer`

const MAX_QUOTE = 200

const SECRETS: RegExp[] = [
  /\bBearer\s+\S+/gi,
  /\bop:\/\/\S+/g,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat|glpat|xox[a-z])[-_A-Za-z0-9]{8,}/g,
  /\bAKIA[0-9A-Z]{12,}/g,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@\S+/gi,
  /[A-Za-z0-9_+/=-]{32,}/g,
]
const HOSTS: RegExp[] = [
  /\b(?:[a-z0-9-]+\.)+(?:ts\.net|local|lan|internal|home\.arpa|localdomain)\b/gi,
  /\b\d{1,3}(?:\.\d{1,3}){3}\b/g,
]
// oxlint-disable-next-line no-control-regex -- exactly what is removed
const CONTROL = /[\u0000-\u001f\u007f-\u009f]+/g

/** Best effort, not a guarantee: the messages are templates around a lead's words, and these are the shapes a secret or a host has. */
export function redact(value: string): string {
  let out = value.replace(/(?<=\S)\?(?=\S*=)\S*/g, '').replace(/(?<=[\w/])#\S*/g, '')
  out = out.replace(/\bfile:\/\/\S*\/([^\s/]+)/gi, 'file://…/$1')
  out = out.replace(
    /(?<![\w:/.~-])~?(?:\/[^\s/"'()<>,;:]+){2,}/g,
    (path) => `…/${path.slice(path.lastIndexOf('/') + 1)}`,
  )
  for (const pattern of SECRETS) out = out.replace(pattern, '[secret]')
  for (const pattern of HOSTS) out = out.replace(pattern, '[host]')
  return out
}

/** A lead's words as the owner reads them in a message: one line, redacted, cut, fenced in quotes it cannot contain. */
export function quote(value: string, max = MAX_QUOTE): string {
  const clean = redact(value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()).replace(/[“”"]/g, "'")
  return `“${clean.length > max ? `${clean.slice(0, max).trimEnd()}…` : clean}”`
}

/** `Issue 12 (software-factory)`: the number and the repo's name first, never a path. */
export const issueHead = (issue: { id: string; repo: string }): string => {
  const name = issue.repo.split('/').filter(Boolean).pop() ?? 'repo'
  return `Issue ${issue.id.replace(/^issue_/, '')} (${name})`
}

type About = { issue: { id: string; repo: string }; link: string }

/**
 * A button posts the option's label as the answer, with the digest of the form it was written for (an amended Decision
 * refuses it). A label redaction would change gets none (the label goes to the line as written), and neither does a
 * Decision with more options than a message has buttons.
 */
function answerActions(url: string, labels: string[], form: string): PageAction[] {
  if (labels.length < 2 || labels.length > MAX_ACTIONS || labels.some((label) => redact(label) !== label)) return []
  return labels.map((label) => ({ label, url, body: JSON.stringify({ answer: label, form }) }))
}

/**
 * The page is the question itself, with the Issue it comes from and its options, one line each, the default marked. The
 * card holds the rest.
 */
export function decisionPage(
  about: About & {
    decision: string
    question: string
    options: readonly { label: string }[]
    default: string | null
    answerUrl: string
    /** the digest of the form the page shows */
    form: string
  },
): Page {
  const labels = about.options.map((option) => option.label)
  const lines = labels.map(
    (label, at) => `${at + 1}. ${quote(label, DECISION_LIMITS.label)}${label === about.default ? ' (default)' : ''}`,
  )
  return {
    key: decisionPageKey(about.decision),
    kind: 'decision',
    checkpoint: about.decision,
    issueId: about.issue.id,
    title: 'Decision',
    body: [`${issueHead(about.issue)} asks: ${quote(about.question)}`, ...lines].join('\n'),
    link: about.link,
    actions: answerActions(about.answerUrl, labels, about.form),
  }
}

export function reviewPage(
  about: About & { artifact: string; revision: number; kind: 'concept' | 'spec'; title: string },
): Page {
  return {
    key: reviewPageKey(about.artifact, about.revision),
    kind: 'review',
    checkpoint: about.artifact,
    issueId: about.issue.id,
    title: about.kind === 'concept' ? 'Concept to review' : 'Spec to review',
    body: `${issueHead(about.issue)} waits for your verdict on ${quote(about.title)} (revision ${about.revision})`,
    link: about.link,
    actions: [],
  }
}

/** An end that comes before he would look on his own; null for none, or a later one. */
export const endsByMorning = (endsAt: Date | null, at: Date): Date | null =>
  endsAt && endsAt.getTime() <= nextMorning(at).getTime() ? endsAt : null

const minutesWords = (minutes: number): string => `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`

const clockWords = (at: Date): string =>
  `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`

/** An Errand's page says the act, the minutes and what stops; the command stands on the page it links. */
export function errandPage(about: {
  link: string
  errand: string
  act: string
  minutes: number | null
  /** the Issue that waits for it and has nothing else to do */
  stops: { id: string; repo: string; title: string } | null
  /** when it ends by itself, before the next morning */
  endsAt: Date | null
}): Page {
  const what = [
    about.minutes === null ? quote(about.act) : `${quote(about.act)}, ${minutesWords(about.minutes)}.`,
    ...(about.stops ? [`${issueHead(about.stops)} ${quote(about.stops.title)} waits for it.`] : []),
    ...(about.endsAt ? [`It ends at ${clockWords(about.endsAt)}.`] : []),
  ]
  return {
    key: errandPageKey(about.errand),
    kind: 'errand',
    checkpoint: about.errand,
    issueId: about.stops?.id ?? '',
    title: 'One step for you',
    body: what.join('\n'),
    link: about.link,
    actions: [],
  }
}

/** What the sitting's notice is filed under: its pages say when the last one went. */
export const SITTING_NOTICE = 'sitting'

export function sittingPage(about: { consoleUrl: string; minutes: number | null; at: Date }): Page {
  return {
    key: key('page', 'sitting', about.at.toISOString()),
    kind: 'errand',
    checkpoint: SITTING_NOTICE,
    issueId: '',
    title: 'At the MacBook',
    body:
      about.minutes === null
        ? 'Something waits for you here, whenever you like'
        : `${minutesWords(about.minutes)} here, whenever you like`,
    link: `${about.consoleUrl.replace(/\/+$/, '')}/yours/sitting`,
    actions: [],
  }
}

/** A claim not recorded within this long was a crashed send's: the page is due again, so it may arrive twice. */
export const PAGE_LEASE_MS = 120_000

/** The wait after the `attempt`th failed send: 30 s, doubling, at most 5 min. */
export const pageBackoffMs = (attempt: number): number => Math.min(30_000 * 2 ** Math.max(0, attempt - 1), 5 * 60_000)
