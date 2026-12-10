const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** An age in the fewest words, for a narrow line: "<1 min", "4 min", "3 h", "2 d". */
export function ageShort(ms: number): string {
  if (ms < MINUTE) return '<1 min'
  if (ms < HOUR) return `${Math.floor(ms / MINUTE)} min`
  if (ms < DAY) return `${Math.floor(ms / HOUR)} h`
  return `${Math.floor(ms / DAY)} d`
}

/** An age in plain words: "just now", "4 min ago", "3 h ago", "2 d ago". */
export function ageWords(ms: number): string {
  return ms < MINUTE ? 'just now' : `${ageShort(ms)} ago`
}
