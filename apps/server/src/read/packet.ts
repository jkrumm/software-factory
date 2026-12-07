import type { PacketSectionInfo } from '@software-factory/contract'

/**
 * A team member's packet as text: a Markdown document of numbered sections, each with a cap in tokens and one cap for the
 * whole. A section over its cap is cut at an entry boundary and says so. Pure: the same entries give the same bytes.
 */

const CHARS_PER_TOKEN = 4

/** The estimate the caps are counted in: 4 characters a token. */
export const tokensOf = (text: string): number => Math.ceil(text.length / CHARS_PER_TOKEN)

export interface PacketSection {
  n: number
  title: string
  /** tokens, the heading included */
  cap: number
  /** one list entry each, most important first (a cut drops from the end); an entry may be several lines */
  entries: readonly string[]
}

/** What a section is given at least, so the sections before it cannot take the whole of it. */
const FLOOR_TOKENS = 25

const CUT_MARK = ' …(cut)'

const cutLine = (left: number): string =>
  `- (cut at this section's cap: ${left} more ${left === 1 ? 'entry' : 'entries'} not shown)`

/** The text cut to `max` characters, never through a surrogate pair. */
const clip = (text: string, max: number): string => text.slice(0, max).replace(/[\uD800-\uDBFF]$/, '')

function renderSection(section: PacketSection, cap: number): { block: string; cut: number } {
  const head = `## ${section.n}. ${section.title}`
  const entries = section.entries.length > 0 ? section.entries : ['- none']
  const blockOf = (lines: readonly string[]): string => `${head}\n\n${lines.join('\n')}\n\n`
  const room = cap * CHARS_PER_TOKEN
  const whole = blockOf(entries)
  if (whole.length <= room) return { block: whole, cut: 0 }
  for (let kept = entries.length - 1; kept > 0; kept--) {
    const block = blockOf([...entries.slice(0, kept), cutLine(entries.length - kept)])
    if (block.length <= room) return { block, cut: entries.length - kept }
  }
  // not even the first entry fits whole: its head is shown, marked
  const rest = entries.length > 1 ? [cutLine(entries.length - 1)] : []
  const spare = room - blockOf(['', ...rest]).length - CUT_MARK.length
  return {
    block: blockOf([`${clip(entries[0] ?? '', Math.max(0, spare))}${CUT_MARK}`, ...rest]),
    cut: entries.length - 1,
  }
}

export function renderPacket(input: { head: string; cap: number; sections: readonly PacketSection[] }): {
  text: string
  tokens: number
  sections: PacketSectionInfo[]
} {
  const head = `${input.head}\n\n`
  let used = tokensOf(head)
  const blocks: string[] = []
  const sections = input.sections.map((section, index): PacketSectionInfo => {
    const after = input.sections.length - index - 1
    const { block, cut } = renderSection(section, Math.min(section.cap, input.cap - used - after * FLOOR_TOKENS))
    blocks.push(block)
    const tokens = tokensOf(block)
    used += tokens
    return { n: section.n, title: section.title, cap: section.cap, tokens, cut }
  })
  const text = `${`${head}${blocks.join('')}`.trimEnd()}\n`
  return { text, tokens: tokensOf(text), sections }
}
