// The one age the plan lists say; nothing here fetches or draws.

/** How long since, short: "12 d", "5 h", "20 min". */
export function ageShort(since: string, now: number): string {
  const ms = Math.max(0, now - Date.parse(since))
  if (ms >= 2 * 86_400_000) return `${Math.floor(ms / 86_400_000)} d`
  if (ms >= 3_600_000) return `${Math.floor(ms / 3_600_000)} h`
  return `${Math.floor(ms / 60_000)} min`
}
