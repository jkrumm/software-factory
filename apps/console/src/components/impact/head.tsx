import { linkOptions } from '@tanstack/react-router'
import { navTarget } from 'basalt-ui/router'
import { groupTokens } from 'basalt-ui/tokens'
import { Meter, type MeterPart } from 'basalt-ui/ui/meter'
import tokens from '@/basalt.tokens'
import { impactFilters } from '@/lib/filters'
import { type Head, type SeenPart, shareWords } from '@/lib/impact'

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

/** One bar of who can see the changes. A part, in the bar or under it, opens its changes. */
export function SeenBar({ head, open }: { head: Head; open: SeenPart | '' }) {
  const shown = head.parts.filter((part) => part.count > 0)
  return (
    <div className="grid min-w-0 gap-3">
      {shown.length === 0 ? null : (
        <div data-testid="impact-bar" className="min-w-0">
          <Meter
            sentence={shown.map((part) => `${part.word} ${part.share}`).join(', ')}
            parts={shown.map((part) => ({
              label: part.word,
              value: part.count,
              ...LOOKS[part.key],
              href: navTarget(
                linkOptions({
                  to: '/results/impact',
                  search: impactFilters.field.part.link(open === part.key ? '' : part.key).search,
                }),
              ),
            }))}
            max={head.total}
            common="neutral"
            format={(value) => shareWords(value, head.total)}
            legend
          />
        </div>
      )}
    </div>
  )
}
