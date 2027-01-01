import { type BottleneckModel, type BottleneckUses } from '@software-factory/contract'
import { ArrowCounterClockwiseIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { useControl, useNow } from 'basalt-ui'
import { BarList, RowList, type RowListProps } from 'basalt-ui/cards'
import { EmptyState, Facts, Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { Meter } from 'basalt-ui/ui/meter'
import { Sheet, SheetContent } from 'basalt-ui/ui/sheet'
import { SERIES } from '@/components/kit/series'
import { CureRow } from '@/components/overview/limit-cure'
import { HeadPart, Part } from '@/components/overview/part'
import { machinesFilters } from '@/lib/filters'
import { capital, figureWords, nextMorning, WHY_WORDS } from '@/lib/limit-room'
import { CAUSE_WORDS } from '@/lib/machines'
import { hhmm, timeWords } from '@/lib/sealed'
import { useBottleneckReading, useBuildNexts, useLimitActs, useStayedReading, useWhy } from '@/queries/now'

type Row = NonNullable<RowListProps['items']>[number]

/** The panel of the limit of one hour, or of this minute: the proof, who uses it, the other limits and the other repairs. */
export function LimitPanel() {
  const [at] = useControl(machinesFilters.field.at)
  return (
    <Sheet state={machinesFilters.field.at}>
      <SheetContent title="The limit">{at === '' ? null : <PanelBody at={at === 'now' ? '' : at} />}</SheetContent>
    </Sheet>
  )
}

function PanelBody({ at }: { at: string }) {
  const { reading } = useBottleneckReading(at)
  const now = useNow(30_000)
  const why = useWhy()
  return (
    <div data-testid="limit-panel" className="flex min-w-0 flex-col gap-6">
      <HeadPart name="panel-head" reading={reading}>
        {(model) => ({
          sentence: titleOf(model),
          facts: [
            model.idle?.line ?? null,
            model.hour ? `The hour from ${timeWords(model.hour, now)}` : null,
            WHY_WORDS[model.kind],
            model.hour ? null : why,
          ],
        })}
      </HeadPart>
      <Part name="proof" reading={reading} height={20} stamp={false}>
        {(model) => <Proof model={model} />}
      </Part>
      <Section title="Who uses it">
        <Part name="uses" reading={reading} height={160}>
          {(model, { old }) => <Uses model={model} old={old} />}
        </Part>
      </Section>
      <Section title="The rest is not the limit">
        <Part name="rest" reading={reading} height={160}>
          {(model) => <Rest model={model} />}
        </Part>
      </Section>
      <Section title="Repairs">
        <Part name="repairs" reading={reading} height={80}>
          {(model, { old }) => <Repairs model={model} old={old} />}
        </Part>
      </Section>
    </div>
  )
}

/** The words of the head, by the kind: a limit that names nothing says it in its own words. */
export function titleOf({ kind, words, hour, idle }: BottleneckModel): string {
  // this minute's idle words are the server's, so the Overview and Limits say the same
  if (kind === 'idle') return idle?.title ?? 'Nothing holds it back. It has no work.'
  if (kind === 'unknown') return 'Not known'
  if (kind === 'other') return hour ? 'No single limit was in the way' : 'No single limit is in the way'
  // a cause is no subject of a sentence ("Starts held back holds it back"), so it is named after the fact
  return hour ? `Was held back by ${words}` : `Held back by ${words}`
}

/** The figures behind the answer, and what a person corrected in it. */
function Proof({ model: { proof, corrected } }: { model: BottleneckModel }) {
  if (proof.length === 0 && !corrected) return null
  return (
    <div className="flex min-w-0 flex-col gap-1 pb-6 text-sm text-muted-foreground">
      {proof.length === 0 ? null : (
        <ul aria-label="Proof" className="flex flex-wrap gap-x-4 tabular-nums">
          {proof.map((line) => (
            <li key={line.words}>{figureWords(line)}</li>
          ))}
        </ul>
      )}
      {corrected ? (
        <p>
          The rule said {corrected.from}. {capital(corrected.by)} corrected it to {corrected.to}: {corrected.why}
        </p>
      ) : null}
    </div>
  )
}

function Uses({ model, old }: { model: BottleneckModel; old: boolean }) {
  const { uses } = model
  if (uses === null) return <EmptyState tier="line" cause="Nothing uses it." />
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
          <Link to="/limits/subscriptions" className="underline underline-offset-2">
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
            <EmptyState tier="line" cause="No step ran on the mini." />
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
  if (check === null) return <EmptyState tier="line" cause="No change merged in the last day." />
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
          { key: 'checks', label: 'Checks and merges', color: SERIES.bar },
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

function Repairs({ model, old }: { model: BottleneckModel; old: boolean }) {
  const { cure, others, hour } = model
  const next = useBuildNexts()
  return (
    <div className="flex min-w-0 flex-col gap-2 text-sm">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <CureRow cure={cure} past={hour !== null} old={old} />
      </div>
      {others.length === 0 ? null : (
        <RowList
          // what he presses to build is never cut: two lines where its title does not fit one
          size={72}
          label="Other repairs"
          items={others.map((other): Row => {
            const item = {
              key: other.issue,
              label: other.title,
              labelLines: 2 as const,
              data: { 'data-testid': 'other-repair' },
            }
            if (other.state === 'building' || other.state === 'live') return { ...item, detail: 'Being built' }
            const first = other.state === 'next'
            // an old reading offers neither way
            const act = {
              label: first ? 'Undo' : 'Build it next',
              disabled: next.busy(other.issue),
              onClick: () => (first ? next.undo : next.put)(other.issue, other.title),
            }
            return { ...item, ...(first ? { detail: 'Built next' } : {}), ...(old ? {} : { act }) }
          })}
        />
      )}
    </div>
  )
}

function Rest({ model }: { model: BottleneckModel }) {
  if (model.rest.length === 0) return <EmptyState tier="line" cause="No figure of the other limits for this time." />
  return <Facts rows={model.rest.map((other) => ({ label: capital(other.words), value: other.figure }))} />
}
