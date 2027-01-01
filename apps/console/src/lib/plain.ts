import { format } from './format.ts'

/** Pure helpers that turn machine text (ids, ISO times, env names) into words for the screen. */

export type SignalPart = { kind: 'text'; text: string } | { kind: 'time'; iso: string }

const ISO_TIME = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/
const ENV_NAME = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const DIGIT_WORD = 'zero|one|two|three|four|five|six|seven|eight|nine'

/** A signal's text without its machine parts; the spaces on both ends are kept so a time part can sit next to it. */
function cleanText(text: string): string {
  return text
    .replace(new RegExp(`\\blead lead-(?:\\s+(?:-\\s+)?(?:${DIGIT_WORD}))+`, 'gi'), 'the lead')
    .replace(new RegExp(`\\s*\\(\\s*${ENV_NAME.source}\\s*\\)`, 'g'), '')
    .replace(new RegExp(`\\s*${ENV_NAME.source}`, 'g'), '')
    .replace(/\blead-\d+-\d+\b/g, 'the lead')
    .replace(/\bissue_\d+\b/g, 'an Issue')
    .replace(new RegExp(`\\s*\\bartifact_${UUID}`, 'gi'), '')
    .replace(new RegExp(`\\s*\\b${UUID}`, 'gi'), '')
    .replace(/\bthe the\b/gi, 'the')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
}

/** A signal's title or text as text and times: ISO times become their own parts, a trailing `Reproduce:` command is dropped. */
export function signalParts(text: string): SignalPart[] {
  const cut = text.replace(/\s*Reproduce:[\s\S]*$/, '')
  const parts: SignalPart[] = []
  const split = new RegExp(`(${ISO_TIME.source})`, 'g')
  for (const [index, piece] of cut.split(split).entries()) {
    if (index % 2 === 1) parts.push({ kind: 'time', iso: piece })
    else if (piece !== '') parts.push({ kind: 'text', text: cleanText(piece) })
  }
  const first = parts[0]
  if (first?.kind === 'text') first.text = first.text.trimStart()
  const last = parts.at(-1)
  if (last?.kind === 'text') last.text = last.text.trimEnd()
  return parts.filter((part) => part.kind === 'time' || part.text !== '')
}

/** One timeline line as a single string: machine parts removed, an ISO time as its clock time ("14:02"). */
export function plainLine(text: string): string {
  return signalParts(text)
    .map((part) =>
      part.kind === 'text'
        ? part.text
        : format.time(new Date(part.iso), { hour12: false, hour: '2-digit', minute: '2-digit' }),
    )
    .join('')
}

/** The source of a signal in words: `agent:argo` is "Agent in argo", `owner:hermes` is "hermes". */
export function sourceLabel(source: string): string | null {
  const value = source.trim()
  if (value === '') return null
  const colon = value.indexOf(':')
  if (colon < 0) return value
  const prefix = value.slice(0, colon)
  const rest = value.slice(colon + 1)
  if (prefix === 'agent') return rest === '' ? 'Agent' : `Agent in ${rest}`
  return /^[A-Za-z][\w.-]*$/.test(rest) ? rest : value
}

const PREVIEW_CHARS = 400

/** Cut to `most` characters (a preview's about 400) at a word, with an ellipsis. */
export function cutAtWord(text: string, most: number = PREVIEW_CHARS): string {
  if (text.length <= most) return text
  const head = text.slice(0, most)
  const space = head.lastIndexOf(' ')
  return `${(space > most / 2 ? head.slice(0, space) : head).replace(/[\s,;:.-]+$/, '')}…`
}
