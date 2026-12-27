import { linkOptions } from '@tanstack/react-router'
import { navTarget } from 'basalt-ui/router'
import { Meter, type MeterPart } from 'basalt-ui/ui/meter'
import { impactFilters } from '@/lib/filters'
import { type Head, type SeenPart, shareWords } from '@/lib/impact'

/** Who sees it: what a person can see in color, the rest quiet, what was not said outlined. */
const LOOKS: Readonly<Record<SeenPart, Pick<Extract<MeterPart, { series?: never }>, 'tone' | 'quiet' | 'outline'>>> = {
  others: { tone: 'good' },
  him: { tone: 'accent' },
  library: { tone: 'warn' },
  agents: { tone: 'info', quiet: true },
  nobody: { tone: 'neutral' },
  notSaid: { tone: 'neutral', outline: true },
}

/** The answer: one sentence over one bar of who can see the changes. A part, in the bar or under it, opens its changes. */
export function Headline({ head, open }: { head: Head; open: SeenPart | '' }) {
  const shown = head.parts.filter((part) => part.count > 0)
  return (
    <div className="grid min-w-0 gap-3">
      <div className="grid gap-1">
        <p data-testid="impact-sentence" className="text-2xl font-semibold text-balance">
          {head.sentence}
        </p>
        <p data-testid="impact-under" className="text-sm text-muted-foreground tabular-nums">
          {head.under}
          {shown.length === 0 ? null : '. A part of the bar opens its changes.'}
        </p>
      </div>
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
                  to: '/impact',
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
