import { EmptyState } from 'basalt-ui/page'
import type { SeenCounts } from '@software-factory/contract'
import { navTarget } from 'basalt-ui/router'
import { groupTokens } from 'basalt-ui/tokens'
import { Meter, type MeterPart } from 'basalt-ui/ui/meter'
import tokens from '@/basalt.tokens'
import { count, SEEN_PART_WORDS, SEEN_PARTS, type SeenPart, shareWords } from '@/lib/impact'
import { listOf, type ShippedSearch } from '@/lib/shipped'

const EDGE = groupTokens('console', tokens.series.console)

/** Who sees it: what a person can see in color, the rest quiet, what was not said outlined. */
const LOOKS: Readonly<
  Record<SeenPart, Pick<Extract<MeterPart, { series?: never }>, 'tone' | 'quiet' | 'outline' | 'innerLine'>>
> = {
  others: { tone: 'good' },
  him: { tone: 'accent' },
  library: { tone: 'warn' },
  agents: { tone: 'info', quiet: true },
  // the palest fill of the bar, under 3 to 1 against the page: its edge is drawn
  nobody: { tone: 'neutral', innerLine: EDGE.cannot },
  notSaid: { tone: 'neutral', outline: true },
}

/** One bar of who can see the changes: picture, legend and filter. A part keeps its changes, a second press all. */
export function SeenBar({ counts, open, search }: { counts: SeenCounts; open: string; search: ShippedSearch }) {
  const total = SEEN_PARTS.reduce((sum, key) => sum + counts[key], 0)
  const shown = SEEN_PARTS.filter((key) => counts[key] > 0)
  if (shown.length === 0) return <EmptyState tier="line" cause="Nothing shipped in this time." />
  return (
    <div data-testid="seen-bar" className="min-w-0">
      <Meter
        sentence={shown.map((key) => `${SEEN_PART_WORDS[key]} ${shareWords(counts[key], total)}`).join(', ')}
        parts={shown.map((key) => ({
          label: SEEN_PART_WORDS[key],
          value: counts[key],
          ...LOOKS[key],
          href: navTarget(listOf({ ...search, seenBy: open === key ? '' : key })),
        }))}
        max={total}
        common="neutral"
        format={(value) => count(value)}
        legend
      />
    </div>
  )
}
