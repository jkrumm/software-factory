// fallow-ignore-file unused-file -- unmounted from the Pulse; row wv-pulse-clean deletes it
import type { EndeavoursModel } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { persisted, useControl, useFormat } from 'basalt-ui'
import { Card, CardBand, Inset } from 'basalt-ui/ui/card'
import { useEffect } from 'react'
import { endeavourLine, nightFigures, nightVisit, runningEndeavours } from '@/lib/pulse-page'
import { useEndeavours } from '@/queries/pulse'

/** When this device last began a morning visit that showed the night. */
const nightSeen = persisted<number | null>('console-night', { version: 1, initial: null })

const LINK =
  'rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50'

/** True on the first visit after a night, and for the half hour that visit lasts; judged again at every tick of `now`. */
function useMorning(now: number): boolean {
  const [shownAt, setShownAt] = useControl(nightSeen)
  const visit = nightVisit(new Date(now), shownAt)
  useEffect(() => {
    if (visit.show && visit.shownAt !== shownAt) setShownAt(visit.shownAt)
  }, [visit.show, visit.shownAt, shownAt, setShownAt])
  return visit.show
}

function EndeavourLink({ endeavour }: { endeavour: EndeavoursModel['endeavours'][number] }) {
  if (endeavour.kind === 'collection')
    return (
      <Link to="/artifacts/collections/$id" params={{ id: endeavour.id.replace(/^collection:/, '') }} className={LINK}>
        {endeavour.title}
      </Link>
    )
  return (
    <Link to="/projects/$name/plan" params={{ name: endeavour.id.replace(/^plan:/, '') }} className={LINK}>
      {endeavour.title} plan
    </Link>
  )
}

/** The morning's digest of the night and the running endeavours, one line each. */
export function Night({ now }: { now: number }) {
  const morning = useMorning(now)
  // read only while it shows: the read starts the server's paragraph writer
  const view = useEndeavours(morning).data
  const format = useFormat()
  if (!morning || !view) return null
  const running = runningEndeavours(view)
  const since = format.dateTime(new Date(view.since))
  return (
    <Card flush data-testid="pulse-night">
      <CardBand title="Overnight" headingLevel={2} subtitle={`since ${since}`} />
      <Inset>
        <div className="flex flex-col gap-2 py-3 pr-3 text-sm">
          {view.night.digest ? <p className="max-w-prose">{view.night.digest}</p> : null}
          <p className="flex flex-wrap gap-x-3 text-muted-foreground tabular-nums">
            {nightFigures(view.night.figures)
              .split(' · ')
              .map((figure) => (
                <span key={figure} className="whitespace-nowrap">
                  {figure}
                </span>
              ))}
          </p>
          {running.length ? (
            <ul className="grid gap-x-6 gap-y-1 @regular:grid-cols-2 @wide:grid-cols-3">
              {running.map((endeavour) => (
                <li key={endeavour.id} className="flex min-w-0 flex-col @regular:flex-row @regular:gap-2">
                  <span className="shrink-0 truncate @regular:max-w-3/5">
                    <EndeavourLink endeavour={endeavour} />
                  </span>
                  <span className="min-w-0 text-muted-foreground @regular:truncate">{endeavourLine(endeavour)}</span>
                </li>
              ))}
            </ul>
          ) : null}
          <Link to="/reading" className={`${LINK} text-muted-foreground`}>
            Open Reading
          </Link>
        </div>
      </Inset>
    </Card>
  )
}
