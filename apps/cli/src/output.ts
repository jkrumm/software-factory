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
 * narrow it. A line that alone passes the limit has no boundary to wait for (the generic form puts a whole list on one
 * line), so its head fills what is left. At or under the limit the text is returned as it is.
 */
export function capPlain(text: string, options: { limit?: number; narrow?: string } = {}): string {
  const limit = options.limit ?? PLAIN_LIMIT
  const total = bytesOf(text)
  if (total <= limit) return text
  const encoder = new TextEncoder()
  const kept: string[] = []
  let used = 0
  for (const line of text.split('\n')) {
    const bytes = encoder.encode(line)
    const separator = kept.length > 0 ? 1 : 0
    const next = used + separator + bytes.length
    if (next > limit) {
      // a character cut in two decodes to U+FFFD: dropped
      const room = Math.max(0, limit - used - separator)
      const head = new TextDecoder().decode(bytes.slice(0, room)).replace(/\uFFFD+$/, '')
      if (bytes.length > limit && head !== '') kept.push(head)
      break
    }
    kept.push(line)
    used = next
  }
  const howTo = options.narrow ? `narrow with ${options.narrow}, or --all` : '--all prints it in full'
  return [...kept, `${Math.round(total / 1024)} KB in all: ${howTo}`].join('\n')
}

/** One answer on stdout: the JSON in one line, or the plain text. */
export const render = (format: Format, json: unknown, plainText: string): string =>
  `${format === 'json' ? JSON.stringify(json) : plainText}\n`
