import type { AccountRow, AccountsView } from '@software-factory/contract'
import { createFormat } from 'basalt-ui'
import { FormField, useLocalControl } from 'basalt-ui/controls'
import { cn } from 'basalt-ui/core/cn'
import { EmptyState, Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { Input } from 'basalt-ui/ui/input'
import { Meter } from 'basalt-ui/ui/meter'
import { Select } from 'basalt-ui/ui/select'
import { Sheet, SheetContent } from 'basalt-ui/ui/sheet'
import { Status } from 'basalt-ui/ui/status'
import { Lozenge } from '@/components/kit'
import { Part, ReadAt } from '@/components/overview/part'
import { meterPercent, meterTone, TONE_TEXT, type Tone } from '@/components/kit/tone'
import {
  defaultHoldModel,
  EXPIRIES,
  type Intent,
  INTENT_LABELS,
  ledgerBars,
  limitsOf,
  type LoginLine,
  loginLines,
  MODE_TONES,
  modeLabel,
  modeSource,
  modeUntil,
  reachLines,
} from '@/lib/accounts'
import { ageWords } from '@/lib/age'
import type { Reading } from '@/lib/sealed'
import { fullRange } from '@/lib/capacity'
import { subscriptionFilters } from '@/lib/filters'
import { resetWords } from '@/lib/strip'
import { useSteer } from './steer'

const day = createFormat({ locale: 'en-GB', timeZone: 'host' })
const QUIET = 'text-sm text-muted-foreground'

/** The account's mode as a Lozenge, with when it ends and where it came from beside it. */
function ModeBadge({ account, now }: { account: AccountRow; now: Date }) {
  const { mode } = account
  const tone: Tone = MODE_TONES[mode.kind]
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <Lozenge tone={tone}>{modeLabel(mode)}</Lozenge>
      {mode.kind === 'normal' ? null : (
        <span className={QUIET}>
          {modeUntil(mode, now)} · {modeSource(mode)}
        </span>
      )}
    </span>
  )
}

function Limits({ account, now }: { account: AccountRow; now: Date }) {
  const limits = limitsOf(account)
  if (limits.length === 0) return <EmptyState tier="line" cause="No reading yet" />
  return (
    <div className="grid gap-1.5">
      {limits.map((limit) => (
        <div key={`${limit.key}-${limit.label}`} className="flex items-center gap-3">
          <span className={cn('w-28 shrink-0', QUIET)}>{limit.label}</span>
          {limit.percent === null ? (
            <span className={cn('flex-1', QUIET)}>–</span>
          ) : (
            <div className="flex-1">
              <Meter
                layout="inline"
                sentence={limit.label}
                value={limit.percent}
                max={100}
                tone={meterTone(limit.percent / 100)}
                format={meterPercent}
              />
            </div>
          )}
          <span className={cn('w-24 shrink-0 text-right tabular-nums', QUIET)}>
            {limit.resetsAt === null ? 'no reset' : `resets ${resetWords(limit.resetsAt, now, 'short')}`}
          </span>
        </div>
      ))}
    </div>
  )
}

function Lanes({ account, lanes }: { account: AccountRow; lanes: string[] }) {
  return (
    <ul aria-label="Lanes" className="grid gap-1 text-sm">
      {lanes.flatMap((lane) => {
        const state = account.lanes[lane]
        if (!state) return []
        return [
          <li key={lane} className="flex min-w-0 items-baseline gap-2">
            <span className="w-24 shrink-0 text-muted-foreground">{lane}</span>
            <span className={cn('min-w-0', !state.open && 'text-muted-foreground')}>
              {state.open ? `takes work, place ${state.position}` : `closed: ${state.why ?? 'no reason given'}`}
            </span>
          </li>,
        ]
      })}
    </ul>
  )
}

function Ledger({ account }: { account: AccountRow }) {
  const bars = ledgerBars(account)
  if (bars.length === 0) return <EmptyState tier="line" cause="No reset recorded yet" />
  return (
    <ul aria-label="Weekly percent at the last resets" className="grid gap-1.5 text-sm">
      {bars.toReversed().map((b) => (
        <li key={b.at} className="flex items-center gap-3">
          <span className={cn('w-28 shrink-0', QUIET)}>
            {day.date(new Date(b.at), 'day')}
            {b.manual ? ' by hand' : ''}
          </span>
          {b.weekly === null ? (
            <span className={cn('flex-1', QUIET)}>no reading</span>
          ) : (
            <div className="flex-1">
              <Meter
                layout="inline"
                sentence={`Week used at the reset of ${day.date(new Date(b.at), 'day')}`}
                value={b.weekly}
                max={100}
                format={meterPercent}
              />
            </div>
          )}
        </li>
      ))}
    </ul>
  )
}

const expiryOptions = (intent: Intent) => EXPIRIES[intent].map((choice) => ({ value: choice.key, label: choice.label }))
const expiryOf = (intent: Intent, key: string) => EXPIRIES[intent].find((c) => c.key === key) ?? EXPIRIES[intent][0]

/** The four intents, each with its expiry, and what the API said back. */
function Actions({ account }: { account: AccountRow }) {
  const steer = useSteer(account)
  const hold = useLocalControl(EXPIRIES['hold-for-a-model'][0].key)
  const pause = useLocalControl(EXPIRIES.pause[0].key)
  const model = useLocalControl(defaultHoldModel(account))
  const [holdKey] = hold.useValue()
  const [pauseKey] = pause.useValue()
  const [modelName] = model.useValue()
  const button = (intent: Intent, key: string) => (
    <Button
      type="button"
      variant="secondary"
      disabled={steer.busy}
      aria-label={`${INTENT_LABELS[intent]} ${account.id}`}
      onClick={() => steer.set(intent, expiryOf(intent, key), modelName)}
    >
      {INTENT_LABELS[intent]}
    </Button>
  )
  return (
    <div className="grid gap-5">
      <div className="grid justify-items-start gap-2">
        {button('fill-first', EXPIRIES['fill-first'][0].key)}
        <span className={QUIET}>Spend it first, {EXPIRIES['fill-first'][0].label.toLowerCase()}.</span>
      </div>
      <div className="grid gap-2">
        <FormField label="Model kept for" control={model}>
          {(bind) => <Input {...bind} />}
        </FormField>
        <FormField label="Hold for" control={hold}>
          {(bind) => (
            <Select
              {...bind}
              aria-label={`Hold ${account.id} for how long`}
              options={expiryOptions('hold-for-a-model')}
            />
          )}
        </FormField>
        <div>{button('hold-for-a-model', holdKey)}</div>
      </div>
      <div className="grid gap-2">
        <FormField label="Pause for" control={pause}>
          {(bind) => (
            <Select {...bind} aria-label={`Pause ${account.id} for how long`} options={expiryOptions('pause')} />
          )}
        </FormField>
        <div>{button('pause', pauseKey)}</div>
      </div>
      {account.mode.source === 'override' && account.mode.kind !== 'normal' ? (
        <div>
          <Button
            type="button"
            variant="ghost"
            disabled={steer.busy}
            aria-label={`Back to normal ${account.id}`}
            onClick={steer.clear}
          >
            Back to normal
          </Button>
        </div>
      ) : null}
      {steer.error ? (
        <div role="alert">
          <Status tone="bad">{steer.error.message}</Status>
        </div>
      ) : null}
    </div>
  )
}

/** One line per machine and check: where the account's login ends, or what the quota sample says about its token. */
function Logins({ lines, readAt, now }: { lines: LoginLine[]; readAt: string | null; now: Date }) {
  if (lines.length === 0) return null
  return (
    <Section
      title="Logins"
      {...(readAt === null ? {} : { summary: `read ${ageWords(now.getTime() - new Date(readAt).getTime())}` })}
    >
      <ul aria-label="Logins" className="grid gap-1 text-sm">
        {lines.map((line) => (
          <li key={line.key} data-state={line.state} className="flex min-w-0 items-baseline gap-2">
            <span className="w-20 shrink-0 text-muted-foreground">{line.machine}</span>
            <span className="w-14 shrink-0 text-muted-foreground">{line.label}</span>
            <span className={cn('min-w-0 tabular-nums', TONE_TEXT[line.tone])}>{line.words}</span>
          </li>
        ))}
      </ul>
    </Section>
  )
}

function AccountBody({
  account,
  view,
  now,
  old,
}: {
  account: AccountRow
  view: AccountsView
  now: Date
  old: boolean
}) {
  const full = fullRange(account, now)
  return (
    <article aria-label={`Account ${account.id}`} data-account={account.id} className="grid min-w-0 gap-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Lozenge tone="neutral">{account.plan}</Lozenge>
        <ModeBadge account={account} now={now} />
        <span className={cn('ml-auto tabular-nums', QUIET)}>
          {account.leads.length} {account.leads.length === 1 ? 'lead' : 'leads'} running
        </span>
      </div>
      {old ? null : (
        <p data-testid="forecast">
          <span className={QUIET}>Likely full </span>
          <span className="font-semibold">{full.text}</span>
          {full.sub ? <span className="text-muted-foreground">, {full.sub}</span> : null}
          {account.closed ? <span className={QUIET}> · closed: {account.closed.why}</span> : null}
        </p>
      )}
      <Logins
        lines={[...reachLines(view), ...loginLines(view, account.id, now)]}
        readAt={view.health?.at ?? null}
        now={now}
      />
      <Section title="Limits">
        <div className="grid min-w-0 gap-4">
          <Limits account={account} now={now} />
          <Lanes account={account} lanes={view.lanes} />
        </div>
      </Section>
      <Section title="Weekly percent at the last resets">
        <Ledger account={account} />
      </Section>
      <Section title="Steer this account">
        {old ? (
          <p className={QUIET}>Waits for a new reading.</p>
        ) : (
          <div data-act>
            <Actions account={account} />
          </div>
        )}
      </Section>
    </article>
  )
}

/**
 * Everything of one account beside the page: the forecast, the logins per machine, each limit and lane, the last resets
 * and the four intents with their expiry. The URL names the open account, so a link opens it. It opens outside the page, so
 * it takes the reading itself: an old one is grey with its time here too, with no forecast and nothing to steer.
 */
export function AccountSheet({ reading, now }: { reading: Reading<AccountsView>; now: Date }) {
  const [id] = subscriptionFilters.field.account.useValue()
  return (
    <Sheet state={subscriptionFilters.field.account}>
      <SheetContent title={id === '' ? 'Account' : id}>
        {reading.state === 'old' && reading.readAt ? (
          <p className="text-xs text-muted-foreground tabular-nums">
            Old, <ReadAt at={reading.readAt} />
          </p>
        ) : null}
        <Part name="account" reading={reading} height={480} stamp={false}>
          {(view, { old }) => {
            const account = view.accounts.find((a) => a.id === id)
            if (!account) return <EmptyState tier="line" cause={`No account named ${id}.`} />
            return <AccountBody account={account} view={view} now={now} old={old} />
          }}
        </Part>
      </SheetContent>
    </Sheet>
  )
}
