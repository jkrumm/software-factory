import { useState, type ReactNode } from 'react'
import { Fold } from '@/components/kit/fold'
import { TONE_TEXT } from '@/components/kit/tone'
import { format } from '@/lib/format'
import { wayOf } from '@/lib/way'
import { useSpans } from '@/queries/story'
import { ItsWay } from './way'

/**
 * "How it was built": its minutes in the fold's own line, then the way as one drawing. Open while the change runs, closed
 * once it shipped. `children` are read only once it has been open.
 */
export function HowBuilt({ id, open, children }: { id: number; open: boolean; children?: ReactNode }) {
  const spans = useSpans(id)
  const way = spans.data ? wayOf(spans.data) : null
  const [shown, setShown] = useState(open)
  const [seen, setSeen] = useState(open)
  // a link of the page may name an attempt after it stood closed
  const [asked, setAsked] = useState(open)
  if (open !== asked) {
    setAsked(open)
    if (open) {
      setShown(true)
      setSeen(true)
    }
  }
  // a change whose spans and agent are gone has nothing to unfold
  const gone = spans.data !== undefined && way === null && !open
  if (gone && !children) return null
  return (
    <Fold
      title="How it was built"
      open={shown}
      onOpenChange={(next) => {
        setShown(next)
        if (next) setSeen(true)
      }}
      summary={
        way ? (
          <>
            {`${format.number(way.minutes)} minutes${way.running ? ' so far' : ''}`}
            {way.lostMinutes > 0 ? <span className={TONE_TEXT.warn}>{`, ${way.lostMinutes} for nothing`}</span> : null}
            {way.usual === null ? null : `, usually ${way.usual}`}
          </>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-6">
        {gone ? null : <ItsWay id={id} headless />}
        {seen ? children : null}
      </div>
    </Fold>
  )
}
