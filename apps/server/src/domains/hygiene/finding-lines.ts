import * as z from 'zod'

/**
 * The finding lines a declared probe (`hygiene.probes`) may print: a line starting with this prefix at its first column, then one
 * JSON object. A key, the project that owns the subject, a measured figure and the value that counts as fixed, so the finding
 * is filed in its owner's repo and heals when the figure is back (`docs/hygiene.md` "A probe that finds many things").
 */
export const FINDING_PREFIX = 'FACTORY-FINDING '

const COMPARISONS = ['<', '<=', '>', '>='] as const
export type Comparison = (typeof COMPARISONS)[number]

/** One probe-chosen key: no colon, so `probe:<name>:<key>` splits and prefixes cleanly. */
const Key = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/)

const FindingLine = z.strictObject({
  key: Key,
  /** a project's name or its repo text: resolved by the pass, which knows the projects */
  repo: z.string().min(1).max(200),
  figure: z.strictObject({ value: z.number().finite(), unit: z.string().min(1).max(16) }),
  fixed: z.strictObject({ op: z.enum(COMPARISONS), value: z.number().finite() }),
  evidence: z.string().min(1),
})

export type FindingLine = z.infer<typeof FindingLine>

export type ParsedLines = { ok: true; lines: FindingLine[] } | { ok: false; error: string }

/** Whether the figure meets the fixed value: the finding is healed, whatever Issue it filed. */
export function meetsFixed(line: Pick<FindingLine, 'figure' | 'fixed'>): boolean {
  const { value } = line.figure
  const { op, value: bound } = line.fixed
  switch (op) {
    case '<':
      return value < bound
    case '<=':
      return value <= bound
    case '>':
      return value > bound
    case '>=':
      return value >= bound
  }
}

/** Whether the probe's output holds a finding line (a line that starts with the prefix). */
export const hasFindingLines = (output: readonly string[]): boolean =>
  output.some((line) => line.startsWith(FINDING_PREFIX))

/**
 * Every finding line of a probe's output, in order. One malformed line, an unknown field or a repeated key is an error
 * naming the line: a probe that printed half a verdict says nothing, so the run never judges on the lines that did parse.
 */
export function parseFindingLines(output: readonly string[]): ParsedLines {
  const lines: FindingLine[] = []
  const seen = new Set<string>()
  for (const [index, line] of output.entries()) {
    if (!line.startsWith(FINDING_PREFIX)) continue
    const where = `output line ${index + 1}`
    let raw: unknown
    try {
      raw = JSON.parse(line.slice(FINDING_PREFIX.length))
    } catch {
      return { ok: false, error: `${where}: not JSON after the ${FINDING_PREFIX.trim()} prefix` }
    }
    const parsed = FindingLine.safeParse(raw)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      return { ok: false, error: `${where}: ${issue?.path.join('.') || 'the object'}: ${issue?.message ?? 'invalid'}` }
    }
    // one key, one finding: the key of the filed finding has no owner in it, so two owners could not heal apart
    if (seen.has(parsed.data.key)) return { ok: false, error: `${where}: repeats the key ${parsed.data.key}` }
    seen.add(parsed.data.key)
    lines.push(parsed.data)
  }
  return { ok: true, lines }
}
