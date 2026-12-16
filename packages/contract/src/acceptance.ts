/** What leads put before the status: a list marker, a number, `AC2:`, bold or backticks. */
const LEAD_IN =
  /^\s*(?:(?:[-*\u2022>]+|\d+[.)]|\[[ xX\u2713\u2714]\]|[\u2705\u2713\u2714\u274C\u2717\u2718\u2611\u2610]\uFE0F?|(?:ac|criterion|acceptance)[ _-]?#?\d*\s*[:.)\u2013\u2014-])\s*)*[*_`]*/i
/** `met: why`, also `met - why`, `Met \u2014 why`, `**not met**: why`, `NOT_MET: why`, `met (verified): why`. */
const STATEMENT = /^(not[\s_-]*met|met)[*_`]*(?:\s*\([^)]*\))?\s*(?::|[-\u2013\u2014]+|=)\s*[*_`]*\s*(\S[\s\S]*)$/i

/**
 * The status an acceptance line states, with its why, or null when it states neither met nor not met. The one grammar
 * the server reads a line by (a line with no status is stored as not met) and the CLI checks a `--acceptance` line by
 * beside `--met` or `--not-met`.
 */
export function statedAcceptance(line: string): { status: 'met' | 'not_met'; text: string } | null {
  const found = STATEMENT.exec(line.replace(LEAD_IN, ''))
  if (!found?.[1] || !found[2]) return null
  return { status: /^met$/i.test(found[1]) ? 'met' : 'not_met', text: found[2].trim() }
}
