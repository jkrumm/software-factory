/**
 * The words of a machine in a text the owner reads (`/v1/yours`, and the notice at a request for his hands): a commit hash,
 * a path, a flag, a setting or a check's own output, a stored id and the word "Errand". Pure.
 */

const HASH = /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/g
const PATH =
  /(?<![\w/.])(?:(?:~|\.{1,2})\/[\w.@-]*(?:\/[\w.@-]*)*|\/[\w@][\w.@-]*(?:\/[\w.@-]*)*)|\b[\w-]+\.(?:ts|tsx|js|sh|json|ya?ml|md|plist|log|env|toml|sql)\b/g
const FLAG = /(?<![\w-])--[a-z][\w-]*/g
const SETTING = /\b[A-Za-z_][\w.]*=[^\s,;)]+|\b[A-Z]{2,}(?:_[A-Z0-9]+)+\b/g
const ID = /\b(?:errand|decision|artifact|issue|gate)_\w+/g
const ERRAND = /\berrands?\b/gi

const KINDS = [
  ['a commit hash', HASH],
  ['a path', PATH],
  ['a flag', FLAG],
  ['a setting or a check output', SETTING],
  ['a stored id', ID],
  ['the word "Errand"', ERRAND],
] as const

const URL_PATTERN = /\bhttps?:\/\/[^\s)>"'`]+/g

/** `/login` behind "type" is a command of his, not a path. */
const TYPED = /(?<=\b[Tt]ype )\/[a-z][\w-]*(?![\w/-]|\.\w)/g

/** A web address is his to open, a name in backticks his to copy and a typed command his to type: none counts. */
const prose = (text: string): string =>
  text
    .replace(URL_PATTERN, ' ')
    .replace(TYPED, ' ')
    .replace(/`[^`]*`/g, ' ')

/** What kinds of machine words the text holds, each once, in a fixed order. */
export function machineWords(text: string): string[] {
  const read = prose(text)
  return KINDS.flatMap(([kind, pattern]) => (new RegExp(pattern.source, pattern.flags).test(read) ? [kind] : []))
}

/** The sentences of a text that are plain; null when none is. */
export function plainText(text: string | null): string | null {
  if (text === null) return null
  if (machineWords(text).length === 0) return text
  const kept = text
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((sentence) => sentence.trim() !== '' && machineWords(sentence).length === 0)
    .join(' ')
  return kept === '' ? null : kept
}

/** The act cannot be left out: it keeps its sentence and loses only the machine's words. */
export function plainAct(title: string, product: string | null): string {
  if (machineWords(title).length === 0) return title
  const urls: string[] = []
  const keep = (found: string) => {
    urls.push(found)
    return `\uE000${urls.length - 1}\uE000`
  }
  const held = title.replace(URL_PATTERN, keep).replace(TYPED, keep)
  const cut = held
    .replace(PATH, (found) => found.split('/').findLast((part) => part !== '') ?? '')
    .replace(HASH, '')
    .replace(FLAG, '')
    .replace(SETTING, '')
    .replace(ID, '')
    .replace(ERRAND, 'request')
    // "(build <hash>)" leaves no "(build )" behind
    .replace(/\(\s*(?:(?:build|commit|version|revision|sha)\s*)?\)/gi, '')
    .replace(/\s+([,.;:])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[\s,;:.-]+|[\s,;:-]+$/g, '')
    .replace(/\uE000(\d+)\uE000/g, (_, n: string) => urls[Number(n)] ?? '')
  return cut === '' ? `One step for you${product === null ? '' : ` in ${product}`}` : cut
}

/** The web portals a request names by their own name, with no address to open. */
const PORTALS =
  /\b(?:App Store Connect|GitHub|Cloudflare|Shopify|Jira|Notion|Airtable|Hetzner|Tailscale|Google|Anthropic|OpenAI|Vercel|Sentry)\b/

/** Where a step in a web portal is done, named: its address's host, else the portal the words name first. */
export function portalPlace(texts: readonly string[]): string {
  const words = texts.join('\n')
  const host = /\bhttps?:\/\/([^/\s)>"'`?#]*[^/\s)>"'`?#.,;:])/.exec(words)?.[1]
  if (host !== undefined) return `At ${host}`
  const named = PORTALS.exec(words)?.[0]
  return named === undefined ? 'In a web portal' : `In ${named}`
}

/** What the raiser of a request is told when the act or "if you leave it" holds a machine's words; never a refusal. */
export function wordsNotice(body: { act?: string | undefined; ifLeft?: string | undefined }): string | undefined {
  const found = [...new Set([...machineWords(body.act ?? ''), ...machineWords(body.ifLeft ?? '')])]
  if (found.length === 0) return undefined
  return `he reads the act and --if-left as they stand, and they hold ${found.join(', ')}: write one plain sentence each next time, what he does and what he loses if he leaves it; this one is raised as it is`
}
