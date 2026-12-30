import { Figure, Part } from '@/components/overview/part'
import type { Hours } from '@/lib/hours'
import { workAt } from '@/lib/work-url'
import { listOf, type ResultWindow } from '@/lib/shipped'
import type { NowReadings } from '@/lib/now'
import { NOW_WORDS, STATE_LABELS } from '@software-factory/contract'

/** Queued, at work, shipped: the three counts, each with what it splits into. */
export function Counts({
  now,
  window,
  hours,
}: {
  /** the stretch the figures are of; null: now and the window */
  hours: Hours | null
  /** the window of the figures, for the list behind "shipped" */
  window: ResultWindow

  now: Pick<NowReadings, 'queued' | 'split' | 'atWork' | 'proving' | 'usual' | 'shipped' | 'shippedIn'>
}) {
  return (
    <section aria-label="Counts" data-testid="overview-counts" className="grid min-w-0 grid-cols-3 gap-4">
      {/* the queue behind the figure is the one of now: a stretch opens no list */}
      <Figure
        label={STATE_LABELS.queued}
        word={NOW_WORDS.queued.word}
        reading={now.queued}
        {...(hours ? {} : { list: workAt('can_start,cannot') })}
      >
        {hours ? null : (
          <Part
            name="split"
            reading={now.split}
            height={32}
            className="flex flex-col"
            stamp={now.split.readAt !== now.queued.readAt}
          >
            {({ canStart, cannotYet }) => (
              <>
                <span>{canStart} can start</span>
                <span>{cannotYet} cannot yet</span>
              </>
            )}
          </Part>
        )}
      </Figure>
      <Figure label={STATE_LABELS.atWork} word={NOW_WORDS.atWork.word} reading={now.atWork}>
        <Part name="proving" reading={now.proving} height={16} stamp={false}>
          {(proving) => `and ${proving} ${NOW_WORDS.proving.word}`}
        </Part>
        <Part name="usual" reading={now.usual} height={16} stamp={now.usual.readAt !== now.atWork.readAt}>
          {(usual) => `usually ${usual}`}
        </Part>
      </Figure>
      <Figure label="Shipped" word="shipped" reading={now.shipped} list={listOf({ window, ...hours })}>
        <Part name="shipped-in" reading={now.shippedIn} height={16} stamp={false}>
          {(window) => `in ${window}`}
        </Part>
      </Figure>
    </section>
  )
}
