import { createHash } from 'node:crypto'

/**
 * What makes two Errands the same need, so the second joins the first instead of paging the owner again. One key per
 * Errand, stored when it is raised: `need:` (the lead stated it), else `cmd:` (the same command, whitespace and a trailing
 * `;` aside), else `ask:` (the same one-line ask in the same repo). Beside the key, an Errand with no command is also the same step when its detail holds the same URL (`stepUrlsOf`). A need key and an ask carry their repo; a command is
 * the same command wherever it is raised, and a need key or an ask is the same need in any repo for the raise
 * (`anyRepoKeyOf`).
 */

/** the alphabet of a lead's own need key: a short name, lowercase */
export const NEED_KEY_RE = /^[a-z0-9][a-z0-9._:/-]{0,79}$/

const digest = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 16)

/**
 * What finds a URL in an Errand's detail. One source for the TypeScript read (`stepUrlsOf`) and the store's SQL, so a URL
 * one side reads is the URL the other side compares.
 */
export const STEP_URL_SOURCE = 'https?://[^\\s<>"\'`)\\]]+'

/** What a sentence leaves stuck to the end of a URL. */
const URL_TAIL = /[.,;:!?'"]+$/

/**
 * The URLs of a detail that name a step: one with a path or a query, never a bare host (a site's front page is context, not
 * a step). Trailing punctuation aside, the same text is the same URL.
 */
export function stepUrlsOf(detail: string | null): string[] {
  if (detail === null) return []
  const urls = new Set<string>()
  for (const found of detail.matchAll(new RegExp(STEP_URL_SOURCE, 'g'))) {
    const url = found[0].replace(URL_TAIL, '')
    const parsed = URL.canParse(url) ? new URL(url) : null
    if (parsed !== null && (parsed.pathname !== '/' || parsed.search !== '')) urls.add(url)
  }
  return [...urls]
}

/** A command with its whitespace collapsed and no trailing `;` or `&`: what a person would call the same command. */
export const normalizeCommand = (command: string): string =>
  command
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[\s;&]+$/, '')

/** An ask in a word list: lowercase, no punctuation, one space between words. */
export const normalizeAsk = (summary: string): string =>
  summary
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/**
 * A `need:` or `ask:` key without its repo, or null for a key that has none (`cmd:` is the same command everywhere). One
 * outage raised the same need from three repos: the raise compares this form too, so it is one Errand.
 */
export function anyRepoKeyOf(matchKey: string | null): string | null {
  const m = matchKey === null ? null : /^(need|ask):[^:]*:(.+)$/s.exec(matchKey)
  return m ? `${m[1]}:${m[2]}` : null
}

/**
 * The group an Errand that reached the owner belongs to: its match key; with none, its repo (none for a request) and its
 * ask. Null when the summary says nothing to group by.
 */
export function groupKeyOf(input: { matchKey: string | null; repo: string | null; summary: string }): string | null {
  if (input.matchKey !== null) return input.matchKey
  const ask = normalizeAsk(input.summary)
  return ask === '' ? null : `same:${input.repo ?? '-'}:${digest(ask)}`
}

/** An Errand's words and fields as the same-need comparison reads them: a stored one's, or a new one's before it is stored. */
export interface NeedFacts {
  summary: string
  detail: string | null
  command: string | null
  check: string | null
  /** what it needs, when that is stated or known */
  need: string | null
  /** the key its raiser gave it: a lead's need key or a request key; null when it gave none */
  key: string | null
}

/** A distinctive reference is at least this long and has a separator in it: a path, an op:// ref, a key name, a file. */
const ANCHOR_MIN = 8
const ANCHOR_TOKEN = /[A-Za-z0-9~/][A-Za-z0-9_.~/:@-]{7,}/g
const ANCHOR_SEPARATOR = /[-_./:~@]/
/** A quoted literal of a command or check, grep -q 'external volume present': the quote opens after a space or an operator, never inside a word. */
const QUOTED = /(?:^|[\s(=|;&])(?:'([^']{10,})'|"([^"]{10,})")/g

/** How many distinctive references two Errands share before they are one need. */
const SHARED_ANCHORS = 2

/**
 * The distinctive references in an Errand's words: paths, op:// refs (and the field they end in), key and file names,
 * URLs, and the quoted literals of its command and check. Two Errands that name the same references name the same step,
 * whoever raised them and however they worded it. Lowercase, no sentence punctuation.
 */
function needAnchorsOf(input: Pick<NeedFacts, 'summary' | 'detail' | 'command' | 'check'>): Set<string> {
  const anchors = new Set<string>()
  const words = [input.summary, input.detail ?? '', input.command ?? '', input.check ?? ''].join('\n')
  for (const found of words.matchAll(ANCHOR_TOKEN)) {
    const token = found[0].replace(/[.,;:]+$/, '').toLowerCase()
    if (token.length < ANCHOR_MIN || !ANCHOR_SEPARATOR.test(token) || !/[a-z]/.test(token)) continue
    anchors.add(token)
    if (token.startsWith('op://')) {
      const field = token.slice(token.lastIndexOf('/') + 1)
      if (field.length >= ANCHOR_MIN && /[a-z]/.test(field)) anchors.add(field)
    }
  }
  for (const found of [input.command ?? '', input.check ?? ''].join('\n').matchAll(QUOTED)) {
    anchors.add(`quoted:${(found[1] ?? found[2] ?? '').trim().replace(/\s+/g, ' ').toLowerCase()}`)
  }
  return anchors
}

/**
 * The words of an `--about`, lowercase, without repeats and sorted, so order and case never matter; null with fewer than
 * two words, which names no one thing. Two open Errands with the same need and the same words here are one.
 */
export function aboutKeyOf(about: string | null): string | null {
  if (about === null) return null
  const words = [...new Set(normalizeAsk(about).split(' '))].filter((word) => word !== '')
  return words.length < 2 ? null : words.toSorted().join(' ')
}

/** The match key of a command: what a person would call the same command has the same one (`normalizeCommand`). */
export const cmdKeyOf = (command: string): string => `cmd:${digest(normalizeCommand(command))}`

/** A thing as `--thing` names it: `<kind>:<id>`, stored lowercase. */
const THING_RE = /^[a-z][a-z0-9_-]{0,39}:[a-z0-9._-]{1,120}$/
const THING_KINDS = ['accessory', 'alert', 'account', 'repo', 'host', 'device', 'credential'] as const
/** The kinds with one step each: the same need for one of these is one Errand. The others can need two, so words decide. */
const ONE_STEP_KINDS: readonly string[] = ['accessory', 'alert', 'device']
const THING_ID_MAX = 120

export const THING_FORM = `thing (<kind>:<id>, the kind one of ${THING_KINDS.join(', ')}; the id letters, digits, dot, dash and underscore, at most ${THING_ID_MAX} characters)`

/** The thing of a `--thing` value: `none` when there is none, null when it has another form. */
export function thingOf(raw: unknown): { thing: string | null } | null {
  const text = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  if (text === '') return { thing: null }
  return THING_RE.test(text) ? { thing: text } : null
}

/** What an answer says of a thing whose kind the factory does not know; null for a known one and for none. */
export function thingNotice(thing: string | null): string | null {
  const kind = thing?.split(':')[0]
  if (kind === undefined || (THING_KINDS as readonly string[]).includes(kind)) return null
  return `"${kind}" is no kind of thing the factory knows (${THING_KINDS.join(', ')}): it is stored as given`
}

/** An alert's subject (`<monitor> [<group>]`) as a thing: what an id may not hold becomes a dash. */
export function alertThingOf(subject: string): string | null {
  const id = subject
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (id === '') return null
  return `alert:${id.length <= THING_ID_MAX ? id : `${id.slice(0, THING_ID_MAX - 17)}-${digest(subject)}`}`
}

/** Two Errands that name different things are never joined by the factory, whatever their words. */
export const differentThings = (a: string | null, b: string | null): boolean => a !== null && b !== null && a !== b

/** Whether the same need for this thing is one Errand before any words are compared. */
export const thingNamesOneStep = (thing: string | null): boolean =>
  thing !== null && ONE_STEP_KINDS.includes(thing.split(':')[0] ?? '')

/** Two different commands are never one Errand: his hands would run only the first. */
export const differentCommands = (a: string | null, b: string | null): boolean =>
  a !== null && b !== null && normalizeCommand(a) !== normalizeCommand(b)

/**
 * Whether two Errands are the same need though no command, check, need key or ask is equal: they are not two different
 * commands, were not given two different needs, and share at least SHARED_ANCHORS references. By words and fields only.
 * Errands that both carry a key are not compared here: a key's own rules (the supersede of a request) answer that, and a
 * lead that gives its Errand a need key of its own says it is a new need.
 */
export function sameNeed(a: NeedFacts, b: NeedFacts): boolean {
  if (a.key !== null && b.key !== null) return false
  if (a.need !== null && b.need !== null && a.need !== b.need) return false
  if (differentCommands(a.command, b.command)) return false
  const own = needAnchorsOf(a)
  let shared = 0
  for (const anchor of needAnchorsOf(b)) if (own.has(anchor) && ++shared >= SHARED_ANCHORS) return true
  return false
}

/** The need key a lead stated, read back from a match key (need:<repo>:<key>); null for any other key. */
export function needKeyOf(matchKey: string | null): string | null {
  const m = matchKey === null ? null : /^need:[^:]*:(.+)$/s.exec(matchKey)
  return m?.[1] ?? null
}

/** How long an Errand the owner marked done or answered still stands for the same need raised again. */
export const RECENT_DONE_MS = 48 * 3_600_000

/** The refusal of a need that was done or answered not long ago: when, by whom, what he wrote, and how to raise it anyway. */
export function refuseRecentlyDone(done: {
  id: string
  doneAt: Date
  closedBy: string | null
  doneNote: string | null
  answered?: boolean
}): string {
  const note = (done.doneNote ?? '').split('\n')[0]?.trim().slice(0, 160) ?? ''
  const said = note === '' ? '' : `: ${JSON.stringify(note)}`
  const at = done.doneAt.toISOString().slice(0, 16).replace('T', ' ')
  return `this is the need of ${done.id}, ${done.answered ? 'answered' : 'done'} at ${at} UTC by ${done.closedBy ?? 'the owner'}${said}. It is not raised again within 48 hours of that. If the step is still missing, say so with a need key it did not carry (--need-key on errand raise, --key on errand request) and what shows the step is missing, or run another command. Nothing was raised.`
}

export function matchKeyOf(input: {
  /** the repo whose Issue raised it, or the asker of a request */
  repo: string
  needKey: string | null
  command: string | null
  summary: string
}): string | null {
  if (input.needKey !== null) return `need:${input.repo}:${input.needKey}`
  if (input.command !== null) return cmdKeyOf(input.command)
  const ask = normalizeAsk(input.summary)
  return ask === '' ? null : `ask:${input.repo}:${digest(ask)}`
}
