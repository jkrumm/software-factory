import { format } from '@/lib/format'
import type { SinceItem } from '@software-factory/contract'
import {
  ArrowCounterClockwiseIcon,
  BroomIcon,
  FunnelIcon,
  type Icon,
  PlusCircleIcon,
  ProhibitIcon,
  RocketLaunchIcon,
  SirenIcon,
} from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { persisted } from 'basalt-ui'
import { useEffect, useRef } from 'react'
import { Fold, InfoHint, Section, SinceRow as SinceRowView, Skeleton } from '@/components/kit'
import { TONE_TEXT, TONE_TINT } from '@/components/kit/tone'
import { adoptStored } from '@/lib/adopt-stored'
import { issueNumber } from '@/lib/needs'
import { useSince, useVisitMark } from '@/queries/needs'
import { isQuiet, SINCE_HAPPENED, type SinceKey, type SinceRow, sinceRows, visitWords, windowWords } from '@/lib/since'
import { cn } from 'basalt-ui/core/cn'
import { useSizeClass } from 'basalt-ui/page'

/** The band's height depends on what happened, so its skeleton takes the height the band had on the last visit (and a typical one before the first). */
const FALLBACK_HEIGHT = { wide: 310, compact: 392 }
const HEIGHT = {
  wide: persisted<number>('console-since-height-wide', { version: 1, initial: FALLBACK_HEIGHT.wide }),
  compact: persisted<number>('console-since-height-compact', { version: 1, initial: FALLBACK_HEIGHT.compact }),
}
for (const [layout, store] of Object.entries(HEIGHT)) {
  adoptStored(store, `console-since-height-${layout}`, (raw) => (Number(raw) >= 48 ? Number(raw) : undefined))
}

const heightOf = (wide: boolean) => (wide ? HEIGHT.wide : HEIGHT.compact)

function rememberedHeight(wide: boolean): number {
  const stored = heightOf(wide).get()
  return stored >= 48 ? stored : wide ? FALLBACK_HEIGHT.wide : FALLBACK_HEIGHT.compact
}

const absolute = (iso: string): string => format.dateTime(new Date(iso), 'long')

/** What happened, as an icon, per category. */
const SINCE_ICON: Record<SinceKey, Icon> = {
  shipped: RocketLaunchIcon,
  failed: ArrowCounterClockwiseIcon,
  dropped: ProhibitIcon,
  screen: FunnelIcon,
  errands: BroomIcon,
  filed: PlusCircleIcon,
  incidents: SirenIcon,
}

/** The categories whose Issue has verification evidence worth a link of its own. */
const HAS_EVIDENCE: ReadonlySet<SinceKey> = new Set(['shipped', 'failed'])

const POPOVER_LINK =
  'inline-flex items-center gap-1 rounded-sm text-sm underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50'

/** One compact row per item; the popover beside it holds the full title, the facts and the links. */
function Items({ row, items, now }: { row: SinceRow; items: SinceItem[]; now: number }) {
  const wide = useSizeClass() !== 'compact'
  return (
    <ul className="grid">
      {items.map((item) => (
        <li key={`${item.issue ?? 'none'}-${item.at}-${item.title}`} className="min-w-0">
          <SinceRowView
            icon={SINCE_ICON[row.key]}
            tone={row.tone}
            outcome={row.label}
            happened={SINCE_HAPPENED[row.key]}
            title={item.title}
            number={item.issue ? issueNumber(item.issue) : null}
            project={item.repo}
            at={item.at}
            now={now}
            side={wide ? 'right' : 'bottom'}
          >
            {item.issue ? (
              <>
                <Link to="/issues/$id" params={{ id: issueNumber(item.issue) }} className={POPOVER_LINK}>
                  Open the Issue
                </Link>
                {HAS_EVIDENCE.has(row.key) ? (
                  <Link
                    to="/issues/$id"
                    params={{ id: issueNumber(item.issue) }}
                    // oxlint-disable-next-line basalt/router-search -- the Issue page's tab is its route's own validated param, no store field holds it
                    search={{ tab: 'evidence' }}
                    className={POPOVER_LINK}
                  >
                    Verification evidence
                  </Link>
                ) : null}
              </>
            ) : null}
          </SinceRowView>
        </li>
      ))}
    </ul>
  )
}

/** The figure on top, the label beneath it with its InfoHint, then what it means and whether it wants anything from the owner. */
function Figure({ row }: { row: SinceRow }) {
  return (
    <>
      <span
        data-tone={row.tone}
        className={cn(
          'w-fit rounded-md px-1.5 text-2xl font-semibold tracking-tight tabular-nums',
          TONE_TINT[row.tone],
          TONE_TEXT[row.tone],
        )}
      >
        {row.count}
      </span>
      <p className="flex items-center gap-0.5 text-sm whitespace-nowrap">
        {row.label}
        {/* the button is taller than the line: it overflows this box, so the line keeps its height */}
        <span className="flex h-5 items-center">
          <InfoHint word={row.hint} />
        </span>
      </p>
      <p data-part="subtitle" className="text-xs text-muted-foreground">
        {row.subtitle}
      </p>
      {row.breakdown ? (
        <p data-part="breakdown" className="text-xs text-muted-foreground">
          {row.breakdown}
        </p>
      ) : null}
    </>
  )
}

function Category({ row, now }: { row: SinceRow; now: number }) {
  return (
    <div className="grid min-w-0 content-start gap-2" data-category={row.key}>
      <div className="grid gap-0.5">
        <Figure row={row} />
      </div>
      {row.shown.length > 0 ? <Items row={row} items={row.shown} now={now} /> : null}
      {row.folded.length > 0 ? (
        <Fold title={`${row.folded.length} more`}>
          <Items row={row} items={row.folded} now={now} />
        </Fold>
      ) : null}
      {row.more > 0 ? <p className="text-xs text-muted-foreground">and {row.more} more</p> : null}
    </div>
  )
}

/** The phone: figure and label per category in two columns, and every item in one Fold below, grouped by category. */
function CompactBand({ rows, now }: { rows: SinceRow[]; now: number }) {
  const listed = rows.filter((row) => row.shown.length + row.folded.length > 0)
  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-2 gap-x-4 gap-y-4 [&>:last-child:nth-child(odd)]:col-span-2">
        {rows.map((row) => (
          <div key={row.key} className="grid min-w-0 content-start gap-0.5" data-category={row.key}>
            <Figure row={row} />
          </div>
        ))}
      </div>
      {listed.length > 0 ? (
        <Fold title="Show what changed">
          <div className="grid gap-5">
            {listed.map((row) => (
              <div key={row.key} className="grid gap-2">
                {/* oxlint-disable-next-line basalt/primitive-bypass -- a category's small label inside the fold; Section draws an h3 at title size, as large as the band's own heading; upstream:5764 */}
                <h3 className="text-xs font-medium text-muted-foreground">{row.label}</h3>
                <Items row={row} items={[...row.shown, ...row.folded]} now={now} />
                {row.more > 0 ? <p className="text-xs text-muted-foreground">and {row.more} more</p> : null}
              </div>
            ))}
          </div>
        </Fold>
      ) : null}
    </div>
  )
}

/**
 * What happened since the owner was last here. It marks his visit (`useVisitMark`), so only this screen mounts it. While loading it holds the band's height; on an error it leaves the band out (the checkpoints are below).
 */
export function SinceBand({ now }: { now: number }) {
  const { data, isPending } = useSince()
  useVisitMark()
  const wide = useSizeClass() !== 'compact'
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (body.current) heightOf(wide).set(Math.round(body.current.offsetHeight))
  }, [data, wide])
  if (isPending) {
    return (
      <Section title="Since you were here">
        <Skeleton height={rememberedHeight(wide)} />
      </Section>
    )
  }
  if (!data) return null
  const rows = sinceRows(data)
  const visit = (
    <time dateTime={data.since} title={absolute(data.since)}>
      {visitWords(data.since, now)}
    </time>
  )
  const span = (
    <time dateTime={data.since} title={absolute(data.since)}>
      {windowWords(data.since, now)}
    </time>
  )
  if (isQuiet(rows)) {
    return (
      <p className="text-sm">
        Nothing changed since you were here <span className="text-muted-foreground">{visit}</span>
      </p>
    )
  }
  return (
    <Section title="Since you were here" hint="visit" aside={span}>
      <div ref={body}>
        {/* the page's own width picks the form: the phone's fold under 480 px, else the grid of categories */}
        <div className="@regular:hidden">
          <CompactBand rows={rows} now={now} />
        </div>
        {/* oxlint-disable-next-line basalt/tw-off-law -- a 20rem track keeps four categories across at 1800 and two on a tablet; CardGrid's 15rem and 30rem tiers give six or three; upstream:5792 */}
        <div className="hidden grid-cols-[repeat(auto-fill,minmax(20rem,1fr))] gap-x-6 gap-y-6 @regular:grid">
          {rows.map((row) => (
            <Category key={row.key} row={row} now={now} />
          ))}
        </div>
      </div>
    </Section>
  )
}
