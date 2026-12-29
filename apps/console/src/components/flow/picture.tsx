import { BAND, HEAD, SHIPPED_WIDE } from '@/components/flow/frame'
import { vars } from 'basalt-ui/core/cn'
import { useRef, useState } from 'react'
import { CameBack, Return } from '@/components/flow/back'
import { Narrow } from '@/components/flow/narrow'
import { eachOf, QueueBox } from '@/components/flow/queue'
import { River } from '@/components/flow/river'
import { SourceRows } from '@/components/flow/sources'
import { Strip } from '@/components/flow/strip'
import { useMarkKeys } from '@/components/mark'
import { type FlowPicture, scaleOf } from '@/lib/flow-picture'
import { useMoves } from '@/lib/flow-moves'
import { useWidth } from '@/lib/width'

/** From here the sources, the queue and the band stand side by side, as the drawing reads from two metres. */
const WIDE = 1100
/** Under this the picture runs from top to bottom. */
const MID = 700
const SOURCES = 220
const STREAMS = 56
const QUEUE = 224

/** A curve from a row of the sources into the queue, `high` wide at both ends. */
const stream = (from: number, to: number, high: number): string =>
  `M0,${from} C${STREAMS / 2},${from} ${STREAMS / 2},${to} ${STREAMS},${to} v${high} C${STREAMS / 2},${to + high} ${STREAMS / 2},${from + high} 0,${from + high} Z`

/** How high the queue's box stands, from its squares. */
function queueHeight({ queue }: FlowPicture): number {
  const each = eachOf(queue)
  const perRow = Math.floor((QUEUE - 32) / 10)
  const groups = [...queue.groups.map((group) => group.count), ...(queue.aside > 0 ? [queue.aside] : [])]
  return groups.reduce((sum, count) => sum + 30 + Math.ceil(count / each / perRow) * 10, 72)
}

function Streams({ picture, height }: { picture: FlowPicture; height: number }) {
  const { sources } = picture
  const scale = scaleOf(picture, BAND)
  const total = sources.reduce((sum, source) => sum + source.came, 0)
  const paths = sources.map((source, i) => {
    const middle = ((i + 0.5) * height) / sources.length
    const high = Math.max(source.came > 0 ? 1.5 : 0, source.came * scale)
    const before = sources.slice(0, i).reduce((sum, one) => sum + one.came, 0)
    return { id: source.id, d: stream(middle - high / 2, height / 2 - (total * scale) / 2 + before * scale, high) }
  })
  return (
    <svg aria-hidden width={STREAMS} height={height} className="shrink-0">
      {paths.map((path) => (
        <path key={path.id} d={path.d} className="fill-muted-foreground/20" />
      ))}
    </svg>
  )
}

/** "this wide is 100 changes". */
function Scale({ picture }: { picture: FlowPicture }) {
  const scale = scaleOf(picture, BAND)
  // nothing came in and nothing shipped: no width to explain
  if (scale === BAND) return null
  const many = [1000, 500, 200, 100, 50, 20, 10, 5, 2, 1].find((count) => count * scale <= 40)
  // a day so small that one change is taller than the bar may be: nothing to explain
  if (many === undefined) return null
  return (
    <p className="flex items-center gap-2 text-xs text-muted-foreground">
      <span
        aria-hidden
        className="h-(--high) w-1 bg-muted-foreground/40"
        style={vars({ '--high': `${many * scale}px` })}
      />
      this wide is {many} {many === 1 ? 'change' : 'changes'}
    </p>
  )
}

export function Picture({ picture, old, now }: { picture: FlowPicture; old: boolean; now: number }) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null)
  const width = useWidth(root)
  const move = useRef<HTMLDivElement>(null)
  // the marks stand once the width is measured: until then there is nothing to remember
  useMoves(move, width === 0 ? null : picture, old)
  const { roving, onKeyDown } = useMarkKeys(picture.stations.flatMap((station) => station.dots.map((dot) => dot.issue)))
  const height = Math.max(360, queueHeight(picture))
  const riverTop = Math.max(0, height / 2 - BAND / 2 - HEAD)
  return (
    <div ref={setRoot} className="@container min-w-0">
      <div
        ref={move}
        role="toolbar"
        tabIndex={-1}
        aria-label="The factory"
        data-testid="flow-picture"
        onKeyDown={onKeyDown}
        className="relative flex min-w-0 flex-col gap-4"
      >
        {width === 0 ? null : width < MID ? (
          <>
            <Narrow picture={picture} width={width} now={now} roving={roving} />
            <Strip standing={picture.standing} />
          </>
        ) : width < WIDE ? (
          <>
            <SourceRows sources={picture.sources} across />
            <QueueBox queue={picture.queue} across />
            <River picture={picture} width={width} top={0} old={old} now={now} roving={roving} />
            <CameBack back={picture.back} />
            <Strip standing={picture.standing} />
          </>
        ) : (
          <>
            <div className="flex min-w-0 items-start">
              <div className="w-(--sources) shrink-0" style={vars({ '--sources': `${SOURCES}px` })}>
                <SourceRows sources={picture.sources} height={height} />
              </div>
              <Streams picture={picture} height={height} />
              <div className="w-(--queue) shrink-0" style={vars({ '--queue': `${QUEUE}px` })}>
                <QueueBox queue={picture.queue} height={height} />
              </div>
              <div className="min-w-0 flex-1">
                <River
                  picture={picture}
                  width={width - SOURCES - STREAMS - QUEUE}
                  top={riverTop}
                  old={old}
                  now={now}
                  roving={roving}
                />
              </div>
            </div>
            <div className="flex items-end pb-3">
              <div className="w-(--before) shrink-0" style={vars({ '--before': `${SOURCES + STREAMS + QUEUE / 2}px` })}>
                <Scale picture={picture} />
              </div>
              {/* from what shipped back into the queue */}
              <Return className="h-6 flex-1">
                <CameBack back={picture.back} />
              </Return>
              {/* ends under the middle of who can see what shipped */}
              <div aria-hidden className="w-16 shrink-0" />
            </div>
            <Strip
              standing={picture.standing}
              widths={{
                sources: SOURCES + STREAMS,
                queue: QUEUE,
                stations: width - SOURCES - STREAMS - QUEUE - SHIPPED_WIDE,
                live: SHIPPED_WIDE,
              }}
            />
          </>
        )}
      </div>
    </div>
  )
}
