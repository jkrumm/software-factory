import { type BottleneckModel, type BottleneckUses, HIS_RULE_WORDS, limitNowWords } from '@software-factory/contract'
import { ArrowCounterClockwiseIcon, ClockCountdownIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { useNow } from 'basalt-ui'
import { BarList } from 'basalt-ui/cards'
import { BandStrip } from 'basalt-ui/charts'
import { DividedItem, DividedList, Facts, Heading } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { Meter } from 'basalt-ui/ui/meter'
import { Status } from 'basalt-ui/ui/status'
import type { ReactNode } from 'react'
import { SERIES } from '@/components/kit/series'
import { BuildNext } from '@/components/overview/build-next'
import { PageStamp, Part } from '@/components/overview/part'
import { RoomsEdge } from '@/components/overview/rooms'
import { Page, PageHeader } from '@/components/page'
import { useRoomPhone, useRoomSize } from '@/lib/pane'
import { useConnection } from '@/lib/connection'
import { capital, cureSentence, figureWords, limitColor, nextMorning, WHY_WORDS } from '@/lib/limit-room'
import { CAUSE_WORDS } from '@/lib/machines'
import { ROOMS } from '@/lib/rooms'
import { hhmm, timeWords } from '@/lib/sealed'
import { useBottleneckReading, useBuildNext, useLimitActs, useStayedReading } from '@/queries/now'

const [, ROOM] = ROOMS

/**
 * The room behind the limit (plan row overview/ov-limit-room): why this one, who uses it, whether it is the only one, what
 * was tried and what is built against it. Every word comes from the record; "why" comes from the kind. At 390 it is the
 * head, who uses it, the cure and what was tried.
 */
export function LimitRoom({ at }: { at: string }) {
  const { reading, note } = useBottleneckReading(at)
  const { label } = useConnection()
  const phone = useRoomPhone()
  const wide = useRoomSize() === 'expanded'
  const main = (
    <div className="flex min-w-0 flex-col gap-6">
      <Part name="head" reading={reading} height={96}>
        {(model) => <Head model={model} />}
      </Part>
      <Section title="Who uses it">
        <Part name="uses" reading={reading} height={160}>
          {(model, { old }) => <Uses model={model} old={old} />}
        </Part>
      </Section>
      <Part name="cure" reading={reading} height={160}>
        {(model, { old }) => <Tried model={model} old={old} />}
      </Part>
    </div>
  )
  const side = phone ? null : (
    <div className="flex min-w-0 flex-col gap-6">
      <Section title="The rest is not the limit">
        <Part name="rest" reading={reading} height={160}>
          {(model) => <Rest model={model} />}
        </Part>
      </Section>
      <Section title="What held it back">
        <Part name="held" reading={reading} height={160}>
          {(model) => <Held model={model} />}
        </Part>
      </Section>
    </div>
  )
  return (
    <Page fluid>
      <PageHeader title={ROOM.name} {...(note ? { note } : {})} />
      <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1">
          <RoomsEdge here={ROOM} />
          <PageStamp reading={reading} way={label} />
        </div>
        {wide ? (
          <div className="grid grid-cols-12 items-start gap-8">
            <div className="col-span-8 min-w-0">{main}</div>
            <div className="col-span-4 min-w-0">{side}</div>
          </div>
        ) : (
          <>
            {main}
            {side}
          </>
        )}
      </div>
    </Page>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <Heading level={2} size="title">
        {title}
      </Heading>
      {children}
    </section>
  )
}

/** The words of the head, by the kind: a limit that names nothing says it in its own words. */
function titleOf({ kind, words, hour }: BottleneckModel): string {
  if (kind === 'idle') return 'Nothing holds it back. It has no work.'
  if (kind === 'unknown') return 'Not known'
  if (kind === 'other') return hour ? 'No single limit held it back' : 'No single limit holds it back'
  // a count of one and his rule are a singular subject: "1 place for Argo holds it back"
  const singular = words.startsWith(HIS_RULE_WORDS) || words.startsWith('1 place ')
  const plural = !singular && (kind === 'places' || kind === 'ci' || kind === 'accounts')
  return `${capital(words)} ${hour ? 'held' : plural ? 'hold' : 'holds'} it back`
}

function Head({ model }: { model: BottleneckModel }) {
  const now = useNow(30_000)
  const { hour, since, proof, corrected } = model
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Heading level={1} size="headline">
        <span className="text-display text-balance">{titleOf(model)}</span>
      </Heading>
      <p className="text-sm text-muted-foreground tabular-nums">
        {hour ? `The hour from ${timeWords(hour, now)}. ` : since ? `Since ${timeWords(since, now)}. ` : ''}
        {WHY_WORDS[model.kind]}
      </p>
      {proof.length === 0 ? null : (
        <ul aria-label="Proof" className="flex flex-wrap gap-x-4 text-sm text-muted-foreground tabular-nums">
          {proof.map((line) => (
            <li key={line.words}>{figureWords(line)}</li>
          ))}
        </ul>
      )}
      {corrected ? (
        <p className="text-sm text-muted-foreground">
          The rule said {corrected.from}. {capital(corrected.by)} corrected it to {corrected.to}: {corrected.why}
        </p>
      ) : null}
      {hour ? (
        <Button size="sm" variant="ghost" className="w-fit" nativeButton={false} render={<Link to="/bottleneck" />}>
          <ClockCountdownIcon />
          Now
        </Button>
      ) : null}
    </div>
  )
}

function Uses({ model, old }: { model: BottleneckModel; old: boolean }) {
  const { uses } = model
  if (uses === null) return <p className="text-sm text-muted-foreground">Nothing uses it.</p>
  switch (uses.form) {
    case 'classes':
      return <Classes uses={uses} stayed={model.kind === 'processor' && model.hour === null} />
    case 'merge':
      return <MergeLine uses={uses} />
    case 'places':
      return <Places model={model} uses={uses} old={old} />
    case 'ci':
      return <Runners uses={uses} />
    case 'accounts':
      return (
        <p className="text-sm">
          The accounts, when each resets and what is left are on{' '}
          <Link to="/subscriptions" className="underline underline-offset-2">
            Subscriptions
          </Link>
          .
        </p>
      )
    case 'parts':
      return <Facts rows={uses.rows.map((row) => ({ label: capital(row.words), value: String(row.value) }))} />
  }
}

type Of<F extends BottleneckUses['form']> = Extract<BottleneckUses, { form: F }>

function Classes({ uses, stayed }: { uses: Of<'classes'>; stayed: boolean }) {
  const unit = uses.unit === 'cores' ? 'cores' : 'GB'
  const unitOf = (value: number): string => (uses.unit === 'cores' && value === 1 ? 'core' : unit)
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <BarList
        title={uses.unit === 'cores' ? 'Cores by kind of work' : 'Memory by kind of work'}
        subtitle={`${uses.total} ${unitOf(uses.total)} in all`}
        format={(value) => `${value} ${unitOf(value)}`}
        bodyRows={Math.max(uses.rows.length, 3)}
        items={uses.rows.map((row) => ({ label: row.name, value: row.value }))}
      />
      {stayed ? <Stayed /> : null}
    </div>
  )
}

/** The checks of the last day that stayed on the mini, by why. */
function Stayed() {
  const reading = useStayedReading()
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="text-sm font-medium">Checks that stayed on the mini, last day</p>
      <Part name="stayed" reading={reading} height={72}>
        {(causes) =>
          causes.length === 0 ? (
            <p className="text-sm text-muted-foreground">No step ran on the mini.</p>
          ) : (
            <Facts
              rows={causes.map((cause) => ({
                label: CAUSE_WORDS[cause.cause],
                value: `${Math.round(cause.cpuHours)} CPU h`,
              }))}
            />
          )
        }
      </Part>
    </div>
  )
}

/** Three changes on the line: one after another today, checked at once with the cure. */
function MergeLine({ uses }: { uses: Of<'merge'> }) {
  const check = uses.checkMinutes
  if (check === null) return <p className="text-sm text-muted-foreground">No change merged in the last day.</p>
  const rows = [
    ...[0, 1, 2].map((ahead) => ({ name: `Today, change ${ahead + 1}`, waits: Math.round(ahead * check) })),
    ...[0, 1, 2].map((change) => ({ name: `With the cure, change ${change + 1}`, waits: 0 })),
  ]
  const runs = Math.round(check)
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="limit-merge">
      <BarList
        title="Three changes, a sketch"
        format={(value) => `${value} min`}
        series={[
          { key: 'waits', label: 'Waits', color: SERIES.faint },
          { key: 'checks', label: 'Checks and merges', color: SERIES.first },
        ]}
        bodyRows={rows.length}
        items={rows.map(({ name, waits }) => ({
          label: name,
          value: waits + runs,
          parts: { waits, checks: runs },
        }))}
      />
      <p className="text-sm text-muted-foreground tabular-nums">
        A sketch, not a measurement: each change takes the median check of the last day, {check} min, and with the cure
        their checks run at once. {uses.merges} merged in that day
        {uses.waitMinutes === null ? '.' : `, after ${uses.waitMinutes} min in line in the median.`}
      </p>
    </div>
  )
}

/** An override's end: the clock time inside the next day, with its day beyond that. */
const endWords = (until: string, now: number): string =>
  Date.parse(until) - now <= 86_400_000 ? hhmm(Date.parse(until)) : timeWords(until, now)

function Places({ model, uses, old }: { model: BottleneckModel; uses: Of<'places'>; old: boolean }) {
  const now = useNow(30_000)
  const { busy, setPlaces, clearPlaces } = useLimitActs(model.project ?? '')
  const more = Math.min(uses.places + 1, uses.max)
  const until = nextMorning(now)
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Facts
        rows={[
          { label: 'Places now', value: String(uses.places) },
          { label: 'Your rule', value: `leads: ${uses.ruled}` },
          { label: 'Set by', value: capital(uses.by) },
          { label: 'In line for one', value: String(uses.waiting) },
        ]}
      />
      {model.hour !== null || old ? null : uses.override ? (
        <div className="flex flex-wrap items-center gap-x-3 text-sm">
          <p>
            {uses.override.places} places until {endWords(uses.override.until, now)}
          </p>
          <Button type="button" variant="ghost" size="sm" data-act disabled={busy} onClick={clearPlaces}>
            <ArrowCounterClockwiseIcon />
            Undo
          </Button>
        </div>
      ) : more > uses.places ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="w-fit"
          data-act
          disabled={busy}
          onClick={() => setPlaces(more, until)}
        >
          {more} places until 08:00
        </Button>
      ) : null}
      {model.lend ? <Lend lend={model.lend} old={old} /> : null}
    </div>
  )
}

/** The one question of the places, his to answer; where lending is on, what it brought. */
function Lend({ lend, old }: { lend: NonNullable<BottleneckModel['lend']>; old: boolean }) {
  const now = useNow(60_000)
  const { busy, answer } = useLimitActs(lend.project)
  const brought = ({ stretches, hours }: { stretches: number; hours: number }) =>
    `${stretches} lent ${stretches === 1 ? 'stretch' : 'stretches'}, ${hours} h, in 30 days`
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="limit-lend">
      {lend.on ? (
        <p className="text-sm">
          Lending is on for {lend.product}
          {lend.since ? ` since ${timeWords(lend.since, now)}` : ''}: {brought(lend.brought)}.
        </p>
      ) : lend.ask && !old ? (
        <>
          <p className="text-sm font-medium">Lend places when nobody else could start?</p>
          <p className="text-sm text-muted-foreground">
            {lend.missed
              ? `${timeWords(lend.missed.at, now)}: ${lend.missed.waiting} changes waited for the places of ${lend.product}, and none was lent.`
              : `No change has waited for the places of ${lend.product} in two weeks.`}
          </p>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" size="sm" data-act disabled={busy} onClick={() => answer(true)}>
              Yes, lend
            </Button>
            <Button type="button" variant="secondary" size="sm" data-act disabled={busy} onClick={() => answer(false)}>
              No, keep off
            </Button>
          </div>
        </>
      ) : lend.since ? (
        <p className="text-sm text-muted-foreground">
          Lending is off for {lend.product}:{' '}
          {lend.by === 'you' ? 'you said no on' : 'the orchestrator turned it off on'} {timeWords(lend.since, now)}.
        </p>
      ) : null}
      {lend.elsewhere.map((other) => (
        <p key={other.product} className="border-t border-border pt-2 text-sm text-muted-foreground">
          Another product: lending is on for {other.product} since {timeWords(other.since, now)}: {brought(other)}.
        </p>
      ))}
    </div>
  )
}

function Runners({ uses }: { uses: Of<'ci'> }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Meter bare sentence={`${uses.peak} of ${uses.cap} jobs at once`} value={uses.peak} max={uses.cap} />
      <p className="text-sm text-muted-foreground tabular-nums">
        {uses.peak} of {uses.cap} jobs at once at the most; {Math.round(uses.minutesAtCap)} min at the limit.
      </p>
    </div>
  )
}

function Tried({ model, old }: { model: BottleneckModel; old: boolean }) {
  const now = useNow(60_000)
  const { tried, cure, others, hour } = model
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <Section title="Against it">
        <CureRow cure={cure} past={hour !== null} old={old} />
        {others.length === 0 ? null : (
          <DividedList padding="compact" label="Other repairs">
            {others.map((other) => (
              <DividedItem key={other.issue} className="flex flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 text-sm">{other.title}</p>
                {other.state === 'building' || other.state === 'live' ? (
                  <span className="text-sm text-muted-foreground">Being built</span>
                ) : (
                  <BuildNext
                    issue={other.issue}
                    title={other.title}
                    next={other.state === 'next'}
                    words="Built next"
                    old={old}
                  />
                )}
              </DividedItem>
            ))}
          </DividedList>
        )}
      </Section>
      <Section title="Tried before">
        {tried.length === 0 ? (
          <p className="text-sm text-muted-foreground">No change was made for it in 30 days.</p>
        ) : (
          <DividedList padding="compact" label="Tried before">
            {tried.map((change) => (
              <DividedItem
                key={`${change.at}-${change.what}`}
                className="flex flex-wrap items-baseline justify-between gap-x-4 text-sm"
              >
                <span className="min-w-0">
                  <span className="text-muted-foreground tabular-nums">{timeWords(change.at, now)}</span> {change.what}
                </span>
                <span className="text-muted-foreground tabular-nums">
                  {change.figure}: {change.before ?? '–'} → {change.after ?? '–'},{' '}
                  <Status tone={change.verdict === 'worked' ? 'good' : 'neutral'}>{change.verdict}</Status>
                </span>
              </DividedItem>
            ))}
          </DividedList>
        )}
      </Section>
    </div>
  )
}

/** The cure itself. The factory starts it on its own: a button only where he took its place back, or for a past hour. */
function CureRow({ cure, past, old }: { cure: BottleneckModel['cure']; past: boolean; old: boolean }) {
  const sentence = cureSentence(cure, useNow(30_000))
  if (cure === null) return <p className="text-sm text-muted-foreground">Nothing is to repair here.</p>
  if (cure === 'none') return <p className="text-sm">{sentence}.</p>
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="min-w-0 text-sm">
        <span className="font-medium">{cure.title}</span>
        <span className="block text-muted-foreground">{sentence}</span>
      </p>
      {cure.state === 'next' && !old ? <Undo issue={cure.issue} title={cure.title} /> : null}
      {cure.state === 'waiting' && (cure.undone || past) ? (
        <BuildNext issue={cure.issue} title={cure.title} next={false} words="" old={old} />
      ) : null}
    </div>
  )
}

function Undo({ issue, title }: { issue: string; title: string }) {
  const { busy, undo } = useBuildNext(issue, title)
  return (
    <Button type="button" variant="ghost" size="sm" data-act disabled={busy} onClick={undo}>
      <ArrowCounterClockwiseIcon />
      Undo
    </Button>
  )
}

function Rest({ model }: { model: BottleneckModel }) {
  if (model.rest.length === 0)
    return <p className="text-sm text-muted-foreground">No figure of the other limits for this time.</p>
  return <Facts rows={model.rest.map((other) => ({ label: capital(other.words), value: other.figure }))} />
}

function Held({ model }: { model: BottleneckModel }) {
  const now = useNow(60_000)
  const { hours, totals } = model.held
  // oldest first, as the server sends them
  const oldest = hours[0]
  const kinds = [...new Set(hours.flatMap((one) => (one.kind ? [one.kind] : [])))]
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <p className="text-sm text-muted-foreground tabular-nums">
        The last {hours.length} hours
        {oldest ? `, since ${timeWords(oldest.hour, now)}` : ''}
      </p>
      <BandStrip
        label="The limit of each hour"
        height={56}
        data={hours}
        x={{ value: (one) => new Date(one.hour), format: (at) => timeWords(new Date(at).toISOString(), Date.now()) }}
        states={[
          ...kinds.map((kind) => ({
            key: kind as string,
            label: capital(limitNowWords(kind)),
            color: limitColor(kind),
          })),
          { key: 'none', label: 'Not judged', color: SERIES.blank },
        ]}
        absentState="none"
        legend={false}
        getBand={(one) => ({ state: one.kind ?? 'none' })}
      />
      {totals.length === 0 ? (
        <p className="text-sm text-muted-foreground">No limit held in these hours.</p>
      ) : (
        <BarList
          title="Hours by limit"
          format={(value) => `${value} h`}
          series={totals.map((total) => ({
            key: total.kind,
            label: capital(total.words),
            color: limitColor(total.kind),
          }))}
          legend={false}
          bodyRows={Math.max(totals.length, 3)}
          items={totals.map((total) => ({
            label: capital(total.words),
            value: total.hours,
            parts: { [total.kind]: total.hours },
          }))}
        />
      )}
    </div>
  )
}
