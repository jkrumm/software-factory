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

export function matchKeyOf(input: {
  /** the repo whose Issue raised it, or the asker of a request */
  repo: string
  needKey: string | null
  command: string | null
  summary: string
}): string | null {
  if (input.needKey !== null) return `need:${input.repo}:${input.needKey}`
  if (input.command !== null) return `cmd:${digest(normalizeCommand(input.command))}`
  const ask = normalizeAsk(input.summary)
  return ask === '' ? null : `ask:${input.repo}:${digest(ask)}`
}
