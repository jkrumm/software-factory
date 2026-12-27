import { Link } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { ChartCard, IntervalTrack, type IntervalSeries } from 'basalt-ui/charts'
import { DividedItem, DividedList, Heading } from 'basalt-ui/page'
import { useState } from 'react'
import { SERIES } from '@/components/kit/series'
import { TONE_TEXT } from '@/components/kit/tone'
import { format } from '@/lib/format'
import { issueNumber } from '@/lib/needs'
import { type Card, barOf, clock, labelOf, type Lane, type Piece, pieceWords, span, type Way, wayOf } from '@/lib/way'
import { useSpans } from '@/queries/story'

/** Solid is work, hatched waits, outline is to come, red failed; all but the red in grey. */
const SERIES_OF: readonly IntervalSeries<Piece['fill']>[] = [
  { key: 'work', label: 'Work', color: SERIES.quiet },
  { key: 'wait', label: 'Wait', color: SERIES.quiet, fill: 'hatched' },
  { key: 'next', label: 'Still to come', color: SERIES.quiet, fill: 'outline' },
  { key: 'failed', label: 'Red run', color: SERIES.bad },
]

const NOTHING = { cause: 'No time of this change is stored until a lead starts on it.' }

function Head({ way, brief }: { way: Way; brief: boolean }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <Heading level={2} {...(brief ? {} : { size: 'headline' as const })}>
          {`${format.number(way.minutes)} minutes${way.running ? ' so far' : ''}`}
          {way.lostMinutes > 0 ? <span className={TONE_TEXT.warn}>{`, ${way.lostMinutes} for nothing`}</span> : null}
        </Heading>
        {way.usual === null ? null : (
          <p className="text-sm text-muted-foreground">{`usually ${way.usual}, the median of 7 days`}</p>
        )}
      </div>
      {way.sentence ? <p className="max-w-xl text-sm">{way.sentence}</p> : null}
    </div>
  )
}

/** On the phone: one bar of the whole, then the lanes as a list with their sums. */
function Stacked({ way }: { way: Way }) {
  const bar = barOf(way)
  return (
    <div className="flex flex-col gap-3">
      <IntervalTrack
        label="The minutes of this change, lane after lane"
        data={bar}
        rows={['All']}
        formatRow={() => ''}
        getRow={() => 'All'}
        getStart={(piece) => piece.from}
        getEnd={(piece) => piece.to}
        series={SERIES_OF}
        getSeries={(piece) => piece.fill}
        getLabel={(piece) => piece.lane}
        getMark={(piece) => piece.mark}
        formatX={(x) => `${Math.round(x / 60)} min`}
        legend={false}
        tooltip={{ rows: (piece) => [{ label: piece.lane, value: span(piece.to - piece.from) }] }}
      />
      <DividedList label="Minutes per lane" padding="compact">
        {way.lanes.map((lane) => (
          <DividedItem key={lane} className="flex items-baseline justify-between gap-3 text-sm">
            <span>{lane}</span>
            <span className="tabular-nums">
              {way.pieces.some((p) => p.lane === lane && p.fill === 'failed') ? (
                <span className={TONE_TEXT.bad}>a run failed </span>
              ) : null}
              {way.pieces.some((p) => p.lane === lane && p.mark) ? (
                <span className={TONE_TEXT.warn}>some for nothing </span>
              ) : null}
              {way.sums[lane] === undefined ? 'to come' : span(way.sums[lane])}
            </span>
          </DividedItem>
        ))}
      </DividedList>
    </div>
  )
}

function Cards({ cards }: { cards: readonly Card[] }) {
  if (cards.length === 0) return null
  return (
    <DividedList label="For nothing" padding="compact">
      {cards.map((card) => (
        <DividedItem
          key={card.id}
          className="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-1 text-sm @regular:flex"
        >
          <span className={cn('w-24 shrink-0 text-xl font-semibold tabular-nums', TONE_TEXT.warn)}>
            {span(card.seconds)}
          </span>
          <span className="order-last col-span-2 min-w-0 flex-1 @regular:order-none">{card.words}</span>
          {card.repair ? (
            <Link to="/issues/$id" params={{ id: issueNumber(card.repair.issue) }} className="underline">
              {card.repair.state === 'open'
                ? 'Repair filed'
                : `Repair is live since ${card.repair.since ? format.date(new Date(card.repair.since)) : 'its ship'}`}
            </Link>
          ) : null}
        </DividedItem>
      ))}
    </DividedList>
  )
}

/**
 * "Its way": where the minutes of one change went and which were for nothing. `brief` (the panel beside a list) keeps the
 * head and the track.
 */
export function ItsWay({ id, brief }: { id: number; brief?: boolean }) {
  const spans = useSpans(id)
  const [picked, setPicked] = useState<string | null>(null)
  const way = spans.data ? wayOf(spans.data) : null
  const selected = way?.pieces.find((piece) => piece.id === picked) ?? null
  return (
    <div className="@container flex min-w-0 flex-col gap-6">
      {way ? <Head way={way} brief={brief === true} /> : null}
      <div className={way ? 'hidden @regular:flex @regular:flex-col @regular:gap-2' : 'flex flex-col gap-2'}>
        <ChartCard
          title="On one clock, min:s"
          phase={spans}
          empty={{ ...NOTHING, when: () => way === null }}
          chart={(box) =>
            way && (
              <IntervalTrack
                label="The minutes of this change on one clock, a lane per kind"
                data={way.pieces}
                rows={way.lanes}
                getRow={(piece) => piece.lane}
                getStart={(piece) => piece.from}
                getEnd={(piece) => piece.to}
                series={SERIES_OF.filter((s) => way.pieces.some((p) => p.fill === s.key))}
                getSeries={(piece) => piece.fill}
                formatX={(x) => clock(new Date(x))}
                getLabel={labelOf}
                getPriority={(piece) =>
                  piece.mark ? Number.MAX_SAFE_INTEGER : piece.to.getTime() - piece.from.getTime()
                }
                getMark={(piece) => piece.mark}
                selection={{ selected, onSelect: (piece) => setPicked(piece?.id ?? null) }}
                rowEnd={(lane) => (way.sums[lane as Lane] === undefined ? '' : span(way.sums[lane as Lane] ?? 0))}
                tooltip={{
                  // short rows: the whole sentence is under the track, where a click puts it
                  rows: (piece) => [
                    ...(piece.machine ? [{ label: 'Machine', value: piece.machine }] : []),
                    ...(piece.mark ? [{ label: 'For nothing', value: 'yes' }] : []),
                  ],
                }}
                height={box.height}
              />
            )
          }
        />
        {way ? (
          <output className="block max-w-xl text-sm wrap-anywhere text-muted-foreground">
            {selected ? pieceWords(selected) : ''}
          </output>
        ) : null}
      </div>
      {way ? (
        <div className="@regular:hidden">
          <Stacked way={way} />
        </div>
      ) : null}
      {way && !brief ? <Cards cards={way.cards} /> : null}
      {way?.unknown ? <p className="max-w-xl text-sm text-muted-foreground">{way.unknown}</p> : null}
    </div>
  )
}
