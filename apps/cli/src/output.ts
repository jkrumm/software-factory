export type Format = 'json' | 'plain'

const cell = (value: unknown): string => {
  if (value === null || value === undefined) return '-'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

const lines = (value: unknown, prefix: string): string[] => {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return Object.entries(value).flatMap(([key, inner]) => lines(inner, prefix ? `${prefix}.${key}` : key))
  }
  return [prefix ? `${prefix}\t${cell(value)}` : cell(value)]
}

/**
 * The plain rendering of a generated command's answer: one `key<TAB>value` line per leaf, nested keys joined by dots,
 * null as `-`; a list is one block per entry. Hand-written verbs print their own plain form.
 */
export function plain(value: unknown): string {
  if (Array.isArray(value)) return value.map((entry) => plain(entry)).join('\n')
  return lines(value, '').join('\n')
}

/** What plain output may be before it is cut: a lead reads it in its context. `--all` lifts it; JSON is never cut. */
export const PLAIN_LIMIT = 8192

const bytesOf = (text: string): number => new TextEncoder().encode(text).length

/**
 * Plain output over `limit` bytes, cut at a line boundary, ending with one line that says how much there is and how to
 * narrow it. A first line that alone passes the limit is cut at the limit. At or under it the text is returned as it is.
 */
export function capPlain(text: string, options: { limit?: number; narrow?: string } = {}): string {
  const limit = options.limit ?? PLAIN_LIMIT
  const total = bytesOf(text)
  if (total <= limit) return text
  const encoder = new TextEncoder()
  const kept: string[] = []
  let used = 0
  for (const line of text.split('\n')) {
    const next = used + encoder.encode(line).length + (kept.length > 0 ? 1 : 0)
    if (next > limit) break
    kept.push(line)
    used = next
  }
  if (kept.length === 0)
    kept.push(new TextDecoder().decode(encoder.encode(text).slice(0, limit)).replace(/\uFFFD+$/, ''))
  const howTo = options.narrow ? `narrow with ${options.narrow}, or --all` : '--all prints it in full'
  return [...kept, `${Math.round(total / 1024)} KB in all: ${howTo}`].join('\n')
}

/** One answer on stdout: the JSON in one line, or the plain text. */
export const render = (format: Format, json: unknown, plainText: string): string =>
  `${format === 'json' ? JSON.stringify(json) : plainText}\n`
