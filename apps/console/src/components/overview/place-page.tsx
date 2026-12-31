import { Link } from '@tanstack/react-router'
import { ControlHome } from 'basalt-ui/controls'
import { EmptyState, Section } from 'basalt-ui/page'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from 'basalt-ui/ui/collapsible'
import { Segmented } from 'basalt-ui/ui/segmented'
import { lazy, type ReactNode, Suspense } from 'react'
import { Loading } from '@/components/loading'
import { LoadMeter } from '@/components/overview/load-meter'
import { Hours } from '@/components/overview/machines'
import { Part } from '@/components/overview/part'
import { useRoomPhone } from '@/lib/pane'
import { MODE_WORDS, type PlaceView, type ProductRuns } from '@/lib/place-page'
import type { Reading } from '@/lib/sealed'
import { useGithubReadsReading, useMacbookReading, useMacbookSwitch, useMiniChecksReading } from '@/queries/now'

// its own chunk: only the mini's page draws it
const MiniHost = lazy(() => import('@/components/overview/mini-host'))

const MODES = (['on', 'auto', 'off'] as const).map((value) => ({ value, label: MODE_WORDS[value] }))

/** One place: its load now against its limit, the last 24 hours, what runs there and who waits. */
export function PlacePage({
  reading,
  at,
  onAt,
}: {
  reading: Reading<{ view: PlaceView | null }>
  at: string
  onAt: (at: string) => void
}) {
  const phone = useRoomPhone()
  return (
    <Part name="place" reading={reading} height={480} stamp={false}>
      {({ view }) =>
        view === null ? null : (
          <div className="flex min-w-0 flex-col gap-6">
            <LoadMeter name={view.block.name} load={view.block.load} full={view.block.load.full} />
            {view.isMacbook ? <Switch /> : null}
            {phone ? (
              <>
                <Work view={view} />
                <Folded title="Load, last 24 hours">
                  <Chart view={view} at={at} onAt={onAt} />
                </Folded>
              </>
            ) : (
              <>
                <Chart view={view} at={at} onAt={onAt} />
                <Work view={view} />
              </>
            )}
            {view.block.key === 'mini' ? (
              <>
                <Suspense fallback={<Loading height={228} />}>
                  <MiniHost />
                </Suspense>
                <Mini />
              </>
            ) : null}
            {view.block.key === 'github-reads' ? <Reads /> : null}
          </div>
        )
      }
    </Part>
  )
}

/** The MacBook's mode: what it is, what that does now, and the three to choose from. */
function Switch() {
  const reading = useMacbookReading()
  const { busy, change } = useMacbookSwitch()
  return (
    <Part name="place-mode" reading={reading} height={72}>
      {(mac, { old }) => (
        <div data-testid="macbook-switch" className="flex min-w-0 flex-col items-start gap-2">
          <p className="text-sm font-medium">Test work on this Mac</p>
          <ControlHome home="command">
            <Segmented
              aria-label="MacBook runner mode"
              options={MODES}
              {...(mac.selected === null ? {} : { value: mac.selected })}
              disabled={mac.disabled || old || busy}
              onValueChange={(mode) => change(mode, mac.selected)}
            />
          </ControlHome>
          <p className="text-sm break-words">{mac.line}</p>
        </div>
      )}
    </Part>
  )
}

function Chart({ view, at, onAt }: { view: PlaceView; at: string; onAt: (at: string) => void }) {
  return <Hours block={view.block} at={at} onAt={onAt} small={false} tall />
}

function Folded({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Collapsible>
      <CollapsibleTrigger variant="row">{title}</CollapsibleTrigger>
      <CollapsibleContent>
        <div className="pt-2">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  )
}

function Work({ view }: { view: PlaceView }) {
  return (
    <div className="@container">
      <div className="grid min-w-0 grid-cols-1 items-start gap-x-8 gap-y-6 @regular:grid-cols-2">
        <Products title="Runs now" groups={view.running} work={view.workRunning} empty="Nothing runs here." />
        <Products
          title="In line"
          groups={view.waiting}
          work={view.workWaiting}
          empty="Nothing waits for it."
          why={view.waitingWhy}
        />
      </div>
    </div>
  )
}

function Products({
  title,
  groups,
  work,
  empty,
  why = null,
}: {
  title: string
  groups: ProductRuns[]
  work: number
  empty: string
  why?: string | null
}) {
  return (
    <Section title={title}>
      <div className="flex min-w-0 flex-col gap-3 text-sm">
        {why === null || (groups.length === 0 && work === 0) ? null : <p className="text-muted-foreground">{why}</p>}
        {groups.map((group) => (
          <div key={group.product} className="flex min-w-0 flex-col">
            <p className="font-medium break-words">{group.product}</p>
            <ul className="flex min-w-0 flex-col tabular-nums">
              {group.steps.map((step) => (
                <li key={step.key} className="flex min-w-0 items-baseline justify-between gap-3">
                  <span className="min-w-0 break-words">{step.step}</span>
                  <span className="shrink-0 text-muted-foreground">{step.since}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
        {work === 0 ? null : (
          <p className="text-muted-foreground">
            {work} work {work === 1 ? 'step' : 'steps'}
          </p>
        )}
        {groups.length === 0 && work === 0 ? <EmptyState tier="line" cause={empty} /> : null}
      </div>
    </Section>
  )
}

/** The mini's five largest checks of the last 24 hours, why each stayed, and the Issue that repairs it. */
function Mini() {
  const reading = useMiniChecksReading()
  return (
    <Section title="Why work stayed here in the last 24 hours">
      <Part name="place-mini" reading={reading} height={200}>
        {(checks) =>
          checks.length === 0 ? (
            <EmptyState tier="line" cause="No check ran on the mini in the last 24 hours." />
          ) : (
            <ul data-testid="mini-checks" className="flex min-w-0 flex-col gap-3 text-sm">
              {checks.map((check) => (
                <li key={check.key} className="flex min-w-0 flex-col">
                  <span className="flex min-w-0 items-baseline justify-between gap-3">
                    <span className="min-w-0 font-medium break-words">{check.name}</span>
                    <span className="shrink-0 text-muted-foreground tabular-nums">{check.figure}</span>
                  </span>
                  <span className="text-muted-foreground">{check.reason}</span>
                  {check.repair === null ? null : (
                    <Link
                      to="/issues/$id"
                      params={{ id: check.repair.issue }}
                      className="inline-flex min-h-6 items-center self-start pointer-coarse:min-h-11 rounded-sm break-words underline focus-ring"
                    >
                      Repair: {check.repair.title}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          )
        }
      </Part>
    </Section>
  )
}

/** Who used GitHub's reads in the open hour, the heaviest first. */
function Reads() {
  const reading = useGithubReadsReading()
  return (
    <Section title="Who used them">
      <Part name="place-reads" reading={reading} height={200}>
        {({ reads }) =>
          reads === null ? (
            <EmptyState tier="line" cause="No hour of reads is on record." />
          ) : (
            <div data-testid="github-callers" className="flex min-w-0 flex-col gap-2 text-sm">
              <p className="tabular-nums">{reads.next}</p>
              <ul className="flex min-w-0 flex-col tabular-nums">
                {reads.callers.map((caller) => (
                  <li key={caller.key} className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
                    <span className="min-w-0 break-words">{caller.caller}</span>
                    <span className="text-muted-foreground">
                      {caller.counted} counted · {caller.free} free · {caller.refused} refused
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )
        }
      </Part>
    </Section>
  )
}
