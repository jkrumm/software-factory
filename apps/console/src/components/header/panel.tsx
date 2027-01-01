import type { Place } from '@software-factory/contract'
import { AT_WORK_STATIONS } from '@software-factory/contract'
import { ArrowClockwiseIcon, ArrowsClockwiseIcon, DownloadSimpleIcon } from '@phosphor-icons/react'
import { Link, type LinkProps } from '@tanstack/react-router'
import { MiniBars } from 'basalt-ui/charts'
import { cn } from 'basalt-ui/core/cn'
import { Heading } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from 'basalt-ui/ui/context-menu'
import { MenuItem } from 'basalt-ui/ui/menu'
import { type ReactNode, useState } from 'react'
import { WeekBar } from '@/components/capacity/week-bar'
import { useRowSteer } from '@/components/capacity/steer'
import { TONE_TEXT } from '@/components/kit/tone'
import { modeLabel } from '@/lib/accounts'
import { STATION_NAMES } from '@/lib/at-work'
import { loadPercent, offWords, quietWord, signName } from '@/lib/header-status'
import type { LiveStatus } from '@/lib/live-status'
import { ageWords, machinesInOrder, whole } from '@/lib/places'
import { hhmm } from '@/lib/sealed'
import { dropSnapshot } from '@/lib/snapshot-storage'
import { resetWords } from '@/lib/strip'
import { answer, type SubscriptionRow } from '@/lib/subscriptions'
import { updateNow } from '@/lib/update'
import type { useStatusReads } from '@/queries/header'
import { readAgain } from '@/queries/read-again'
import { Dot } from './dot'

type Reads = ReturnType<typeof useStatusReads>

/** One row that opens its page: the link covers it, and a control on it stands above the link. */
const ROW =
  'group/row relative flex min-h-8 items-center gap-2 rounded-md px-1 text-sm hover:bg-muted has-focus-visible:bg-muted pointer-coarse:min-h-11'
// the link's cover stands over the row's bars and figures, and a control on the row stands over the cover
const OPENS = 'rounded-sm after:absolute after:inset-0 after:z-1 focus-ring'
const NAME = cn('w-16 shrink-0 truncate', OPENS)
const FIGURE = 'w-12 shrink-0 text-right tabular-nums'
const WORDS = 'min-w-0 flex-1 line-clamp-3 text-xs text-muted-foreground'

function Head({ title, note }: { title: string; note: string | null }) {
  return (
    <div className="flex items-baseline justify-between gap-3 px-1">
      <span className="shrink-0">
        <Heading level={2}>{title}</Heading>
      </span>
      {note === null ? null : <span className="min-w-0 text-right text-xs text-muted-foreground">{note}</span>}
    </div>
  )
}

/** A row's acts on a right click, a long press or the menu key: its page, and what can be done from here. */
function Acts({ row, children }: { row: ReactNode; children: ReactNode }) {
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<li />}>
        <div className={ROW}>{row}</div>
      </ContextMenuTrigger>
      <ContextMenuContent>{children}</ContextMenuContent>
    </ContextMenu>
  )
}

const open = (to: LinkProps, label: string) => (
  <MenuItem render={<Link {...to} />} closeOnClick>
    {label}
  </MenuItem>
)

function AccountRow({ row, now, old }: { row: SubscriptionRow; now: Date; old: boolean }) {
  const steer = useRowSteer(row.account)
  const { account } = row
  // a dead or old reading forecasts nothing, so nothing is steered by it
  const steers = account.auth_ok && account.fresh && !old
  const running = account.leads.length === 0 ? '' : `, ${whole(account.leads.length)} running`
  const words = !account.auth_ok
    ? 'Needs a login'
    : account.mode.kind === 'normal'
      ? quietWord(row.words)
      : `${modeLabel(account.mode)}${running}`
  const to = { to: '/limits/subscriptions', search: { account: row.id } } as LinkProps
  return (
    <Acts
      row={
        <>
          <Link {...to} className={NAME}>
            {row.id}
          </Link>
          <div className="w-16 shrink-0 @narrow:w-24">
            <WeekBar row={row} />
          </div>
          <span className={cn(FIGURE, (old || !account.fresh) && 'text-muted-foreground')}>
            {row.used === null || !account.auth_ok ? '—' : `${whole(Math.round(row.used))} %`}
          </span>
          <span className={cn(WORDS, !account.auth_ok && TONE_TEXT.warn)}>
            {steer.error ? steer.error.message : words}
          </span>
          <span className="relative min-w-12 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
            <span className={cn(steers && 'group-focus-within/row:invisible group-hover/row:invisible')}>
              {row.reset === null ? '' : resetWords(row.reset, now, 'short')}
            </span>
            {steers ? (
              // hidden, not clear: a finger on the reset must not steer
              <span className="invisible absolute top-1/2 right-0 z-2 -translate-y-1/2 whitespace-nowrap group-focus-within/row:visible group-hover/row:visible">
                <Button type="button" size="sm" variant="secondary" disabled={steer.busy} onClick={steer.act}>
                  {steer.label}
                </Button>
              </span>
            ) : null}
          </span>
        </>
      }
    >
      {open(to, 'Open subscription')}
      {steers ? (
        <MenuItem disabled={steer.busy} onClick={steer.act}>
          {steer.label}
        </MenuItem>
      ) : null}
    </Acts>
  )
}

/** 24 hours against the limit: the dashed line is the limit, an hour at or over it is amber. */
function Hours({ place, name }: { place: Place; name: string }) {
  const points = place.hours.map((hour) => {
    const pct = hour.share === null ? null : Math.round(hour.share * 100)
    return {
      value: pct,
      label: hhmm(new Date(hour.at)),
      ...(pct !== null && pct >= 100 ? { tone: 'warn' as const } : {}),
    }
  })
  const at = points.filter((point) => point.value !== null && point.value >= 100).length
  return (
    <span className="relative w-24 shrink-0">
      <MiniBars
        points={points}
        height={20}
        max={125}
        cap={125}
        sentence={`${name}, the last ${points.length} hours against its limit: at or over it in ${at}`}
      />
      <span aria-hidden="true" className="absolute inset-x-0 top-1 border-t border-dashed border-muted-foreground" />
    </span>
  )
}

function placeWords(place: Place, now: number): string {
  if (place.silent) return place.since === null ? 'never heard' : `away ${ageWords(now - Date.parse(place.since))}`
  if (place.state === 'off') return offWords(place)
  if (place.kind === 'github') return 'of its reads this hour'
  const running = place.running.length + place.workRunning
  const waiting = place.waiting.length + place.workWaiting
  return [running === 0 ? null : `${whole(running)} run`, waiting === 0 ? null : `${whole(waiting)} wait`]
    .filter((part) => part !== null)
    .join(', ')
}

function PlaceRow({ place, name, now, old }: { place: Place; name: string; now: number; old: boolean }) {
  const pct = loadPercent(place)
  const to = (
    place.kind === 'machine' ? { to: '/limits/machines/$place', params: { place: place.key } } : { to: '/limits' }
  ) as LinkProps
  return (
    <Acts
      row={
        <>
          <Link {...to} className={NAME}>
            {name}
          </Link>
          <Hours place={place} name={name} />
          <span className={cn(FIGURE, (old || place.silent || pct === null) && 'text-muted-foreground')}>
            {pct === null ? '—' : `${whole(pct)} %`}
          </span>
          <span className={WORDS}>{placeWords(place, now)}</span>
        </>
      }
    >
      {open(to, place.kind === 'machine' ? 'Open machine' : 'Open machines')}
    </Acts>
  )
}

function AtWork({ agents, usual }: { agents: NonNullable<Reads['agents']>; usual: number | null }) {
  const stations = AT_WORK_STATIONS.flatMap((id) => {
    const n = agents.filter((agent) => agent.station === id).length
    return n === 0 ? [] : [`${whole(n)} ${STATION_NAMES[id].toLowerCase()}`]
  })
  return (
    <div className={cn(ROW, 'justify-between')}>
      <span className="min-w-0 flex-1">
        <Link to="/work" className={OPENS}>
          {whole(agents.length)} {agents.length === 1 ? 'agent' : 'agents'} at work
        </Link>
        <span className="pl-3 text-xs text-muted-foreground">{stations.join(', ')}</span>
      </span>
      {usual === null ? null : (
        <span className="shrink-0 text-xs text-muted-foreground">usually {whole(Math.round(usual))}</span>
      )}
    </div>
  )
}

export function StatusPanel({
  status,
  reads,
  rows,
  waiting,
  unreachable,
}: {
  status: LiveStatus
  reads: Reads
  rows: readonly SubscriptionRow[] | null
  waiting: boolean
  unreachable: boolean
}) {
  const [pressed, setPressed] = useState(false)
  const now = new Date(reads.now)
  const load = () => {
    setPressed(true)
    dropSnapshot()
    void updateNow()
  }
  const { places } = reads
  const listed = places
    ? [...machinesInOrder(places), ...places.places.filter((place) => place.key === 'github-reads')]
    : []
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex items-center justify-between gap-3 px-1">
        <span className="flex min-w-0 items-center gap-2 text-sm">
          <Dot tone={status.tone} />
          {status.words}
        </span>
        <Button type="button" size="sm" variant="ghost" onClick={() => void readAgain()}>
          <ArrowClockwiseIcon aria-hidden="true" />
          Read again
        </Button>
      </div>
      <section aria-label="Subscriptions" className="flex flex-col gap-1">
        <Head
          title="Subscriptions"
          note={reads.accounts && !reads.accountsOld ? answer(reads.accounts, now).head : null}
        />
        {rows === null ? (
          <span className="px-1 text-xs text-muted-foreground">Not read yet.</span>
        ) : (
          <ul className="flex flex-col">
            {rows
              .toSorted((a, b) => a.id.localeCompare(b.id))
              .map((row) => (
                <AccountRow key={row.id} row={row} now={now} old={reads.accountsOld} />
              ))}
          </ul>
        )}
      </section>
      <section aria-label="Machines" className="flex flex-col gap-1">
        <Head title="Machines" note={places?.head.waits ?? null} />
        {places ? (
          <ul className="flex flex-col">
            {listed.map((place) => (
              <PlaceRow
                key={place.key}
                place={place}
                // a row has room for the whole name, a sign does not
                name={place.kind === 'github' ? 'GitHub' : signName(place) === 'Mac' ? 'MacBook' : signName(place)}
                now={reads.now}
                old={reads.placesOld}
              />
            ))}
          </ul>
        ) : (
          <span className="px-1 text-xs text-muted-foreground">Not read yet.</span>
        )}
      </section>
      {reads.agents ? <AtWork agents={reads.agents} usual={reads.usual} /> : null}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
        <Link
          to="/limits"
          className="inline-flex items-center rounded-sm px-1 text-sm focus-ring pointer-coarse:min-h-11"
        >
          All limits
        </Link>
        <span className="flex items-center gap-2">
          {waiting ? (
            <Button type="button" size="sm" disabled={pressed || unreachable} onClick={load}>
              <DownloadSimpleIcon aria-hidden="true" />
              Update now
            </Button>
          ) : null}
          <Button type="button" size="sm" variant="ghost" disabled={pressed || unreachable} onClick={load}>
            <ArrowsClockwiseIcon aria-hidden="true" />
            Reload the Console
          </Button>
        </span>
      </div>
      {/* while all is live the dot says it */}
      {status.tone === 'good' ? null : (
        <p data-testid="live-detail" className="px-1 text-xs text-muted-foreground">
          {status.way} {status.age}
        </p>
      )}
    </div>
  )
}
