/** One piece of a merge with conflict markers: text the merge settled, or a conflict between two sides. */
type Segment = string | { ours: string; theirs: string }

/** The text of a merge-file output split into settled text and conflicts; `size` is the marker length it was run with. */
function segmentsOf(merged: string, size: number): Segment[] {
  const open = `${'<'.repeat(size)} `
  const middle = '='.repeat(size)
  const close = `${'>'.repeat(size)} `
  const segments: Segment[] = []
  let settled = ''
  let conflict: { ours: string; theirs: string } | undefined
  let side: 'ours' | 'theirs' = 'ours'
  for (const line of merged.split(/(?<=\n)/)) {
    if (!conflict && line.startsWith(open)) {
      if (settled) segments.push(settled)
      settled = ''
      conflict = { ours: '', theirs: '' }
      side = 'ours'
    } else if (conflict && line.trimEnd() === middle) side = 'theirs'
    else if (conflict && line.startsWith(close)) {
      segments.push(conflict)
      conflict = undefined
    } else if (conflict) conflict[side] += line
    else settled += line
  }
  if (settled) segments.push(settled)
  // a conflict never closed: the output is no merge to resolve, so it matches nothing
  if (conflict) segments.push({ ours: '\0', theirs: '\0' })
  return segments
}

/**
 * Whether `resolved` is what a hand resolution of `merged` (a `git merge-file` output with markers of `size`) can be: the
 * settled text as it is, and each conflict as one side, or both sides' lines in any order. Any other text in a conflict is
 * the resolver's own change. `conflicts` counts the conflicts, so a clean merge is told from a resolved one.
 */
export function resolution(merged: string, resolved: string, size: number): { conflicts: number; ok: boolean } {
  const segments = segmentsOf(merged, size)
  const failed = new Set<string>()
  const match = (i: number, at: number): boolean => {
    if (i === segments.length) return at === resolved.length
    const key = `${i}:${at}`
    if (failed.has(key)) return false
    const segment = segments[i] as Segment
    const options =
      typeof segment === 'string'
        ? [segment]
        : [segment.ours, segment.theirs, segment.ours + segment.theirs, segment.theirs + segment.ours]
    let found = options.some((text) => resolved.startsWith(text, at) && match(i + 1, at + text.length))
    if (!found && typeof segment !== 'string') {
      const both = segment.ours + segment.theirs
      const lines = (text: string) =>
        text
          .split(/(?<=\n)/)
          .filter(Boolean)
          .sort()
      const candidate = resolved.slice(at, at + both.length)
      found =
        candidate.length === both.length &&
        JSON.stringify(lines(candidate)) === JSON.stringify(lines(both)) &&
        match(i + 1, at + both.length)
    }
    if (!found) failed.add(key)
    return found
  }
  return { conflicts: segments.filter((segment) => typeof segment !== 'string').length, ok: match(0, 0) }
}
