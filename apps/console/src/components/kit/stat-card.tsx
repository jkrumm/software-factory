import type { Icon } from '@phosphor-icons/react'
import type { NavTarget } from 'basalt-ui'
import { type Delta, type Fact, StatCard as Card, type StatCardProps as CardProps, type Verdict } from 'basalt-ui/cards'
import { MiniBars, Sparkline } from 'basalt-ui/charts'
import type { ReactNode } from 'react'
import { LANGUAGE } from '@/lib/language.gen'
import { sparkPoints } from '@/lib/spark'
import { cn } from 'basalt-ui/core/cn'
import type { InfoWord } from './info-hint'
import type { Tone } from './tone'

/** A footer pair; a `null` value is a dash. basalt-ui's fact holds a label and a value, so the rest goes to the card's ⓘ. */
export interface FooterPair {
  label: string
  value: string | null
  /** Why the value is a dash. */
  note?: string
  /** A domain word of the label the ⓘ defines. */
  hint?: InfoWord
}

const fact = (pair: FooterPair): Fact => ({ label: pair.label, value: pair.value ?? '–' })

/** The words a footer pair adds to the card's ⓘ: its word's definition, or why it is a dash. */
const footerWords = ({ label, value, note, hint }: FooterPair): string => {
  if (hint) return `${label}: ${LANGUAGE[hint]}`
  return value === null && note ? `${label}: ${note}` : ''
}

export interface StatCardProps {
  icon: Icon
  title: string
  /** A domain word the card's ⓘ defines, from `docs/language.md`. */
  hint?: InfoWord
  /** Names the comparison: "Against the last 7 days". */
  subtitle: string
  /** The large figure; `null` is a value nobody counted, drawn as a dash with `valueNote` under it. */
  value: string | number | null
  /** Why the figure is a dash, when there is no `sub`. */
  valueNote?: string
  /** The change against the comparison: a number (signed here) or a ready string. */
  delta?: {
    value: number | string
    higherIsBetter?: boolean
    /** Overrides the tone read from the sign (a KPI's tone comes from its target). */
    tone?: Tone
  }
  /** A verdict beside the figure: a dot and a word. */
  status?: Verdict
  /** One line under the figure; the card cuts what does not fit, so a long one is repeated in the ⓘ. */
  sub?: string
  /** More words for the ⓘ after the glossary's: what the figure means. */
  about?: string
  /** A line chart from props; the pointer and arrow keys read a point into its label row. */
  series?: { values: number[]; labels?: string[]; target?: number }
  /** Bars from props, the last one in the accent. */
  bars?: number[]
  barLabels?: string[]
  /** Replaces the chart; `null` removes it. */
  chart?: ReactNode
  /** Start, middle and end under the chart. A `chart` that labels itself leaves them out. */
  xLabels?: [string, string, string]
  footer?: [FooterPair] | [FooterPair, FooterPair]
  /** The whole card opens this route. */
  href?: NavTarget
  /** The whole card is a button (not with `href`). */
  onClick?: () => void
  /** A chip beside the title. */
  badge?: CardProps['badge']
  /** The card's own phase: a loading card draws its skeleton at the loaded height. */
  phase?: CardProps['phase']
  /** The title's heading level; basalt-ui's default is 3. */
  headingLevel?: CardProps['headingLevel']
  className?: string
  /** The article's DOM id (an anchor target). */
  id?: string
}

/** The plot with its 16 px label row, and without one: basalt-ui's default box is 72 px either way. */
const BOX = 72
const PLOT = 56

const signed = (value: number | string): string =>
  typeof value === 'number' ? `${value > 0 ? '+' : ''}${value}` : value

/** basalt-ui reads the arrow from the sign and the tint from whether up is good: both follow from the Console's tone. */
function polarityOf(delta: NonNullable<StatCardProps['delta']>): Delta['polarity'] {
  const { tone, higherIsBetter = true } = delta
  if (tone === undefined) return higherIsBetter ? 'up-good' : 'up-bad'
  if (tone !== 'good' && tone !== 'bad') return 'neutral'
  const falling = /^[-−]/.test(signed(delta.value))
  return (tone === 'good') === falling ? 'up-bad' : 'up-good'
}

/** About the characters the narrowest card in use shows of its one sub line. */
const SUB_FITS = 40

/** basalt-ui's `StatCard` fed with what the Console's screens hold. */
export function StatCard({
  icon,
  title,
  hint,
  subtitle,
  value,
  valueNote,
  delta,
  status,
  sub,
  about,
  series,
  bars,
  barLabels,
  chart,
  xLabels,
  footer,
  href,
  onClick,
  badge,
  phase,
  headingLevel,
  className,
  id,
}: StatCardProps) {
  const line = sub ?? (value === null ? valueNote : undefined)
  // the card cuts a long sub line (and hides it when narrower than `narrow`): those words are in the ⓘ too, as is a dash's reason
  const info = [
    hint ? LANGUAGE[hint] : undefined,
    about,
    value === null ? valueNote : undefined,
    sub !== undefined && sub.length > SUB_FITS ? sub : undefined,
    ...(footer ?? []).map(footerWords),
  ]
    .filter((words) => words !== undefined && words !== '')
    .map((words) => (/[.!?]$/.test(words ?? '') ? words : `${words}.`))
    .join(' ')
  const own = chart === undefined && series !== undefined
  const picture =
    chart !== undefined ? (
      chart
    ) : series ? (
      <Sparkline
        sentence={title}
        points={sparkPoints(series.values, series.labels)}
        {...(series.target === undefined ? {} : { reference: series.target })}
        form="area"
        height={xLabels ? BOX : PLOT}
        {...(xLabels ? { axisLabels: xLabels } : {})}
      />
    ) : bars ? (
      <MiniBars
        points={bars.map((value, i) => ({ value, label: barLabels?.[i] ?? `Bar ${i + 1}` }))}
        sentence={title}
        height={PLOT}
      />
    ) : null
  const target: Pick<CardProps, 'href' | 'onClick'> = href !== undefined ? { href } : onClick ? { onClick } : {}
  return (
    // nothing to plot: the card is as tall as its figure and footer, not as its taller neighbour in a grid row
    <article id={id} className={cn('min-w-0', picture === null && 'self-start', className)}>
      <Card
        {...(target as { href: NavTarget })}
        icon={icon}
        title={title}
        subtitle={subtitle}
        {...(badge ? { badge } : {})}
        {...(phase === undefined ? {} : { phase })}
        {...(headingLevel ? { headingLevel } : {})}
        info={info === '' ? undefined : info}
        value={value}
        delta={delta && value !== null ? { value: signed(delta.value), polarity: polarityOf(delta) } : undefined}
        status={status}
        sub={line}
        chart={picture === null ? undefined : () => picture}
        axisLabels={own || picture === null ? undefined : xLabels}
        footer={
          // basalt-ui's fact takes no missing value: the dash is written here
          footer && (footer.length === 1 ? [fact(footer[0])] : [fact(footer[0]), fact(footer[1])])
        }
      />
    </article>
  )
}
