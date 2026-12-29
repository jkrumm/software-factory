import { type Matter, YOURS_GROUPS, type YoursModel } from '@software-factory/contract'
import { PlayIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { useControl, useFormat } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { DividedItem, DividedList, Section, usePhone } from 'basalt-ui/page'
import { Button, buttonVariants } from 'basalt-ui/ui/button'
import { sitting } from '@/lib/sitting'
import { Fold, Lozenge } from '@/components/kit'
import { drawerLink, pageLink } from '@/components/yours/link'
import { optionIndex } from '@/lib/needs'
import { outbox } from '@/lib/outbox'
import { answeredInRow, endsSoon, GROUP_TITLE, intakeWords, matterLine, PHONE_GROUPS, sittingWords } from '@/lib/yours'
import { useDecision } from '@/queries/needs'
import { useAnswer } from './answer.ts'
import { SettledSection } from './settled-section.tsx'

const FOOT_LINK =
  'inline-flex w-fit items-center rounded-sm pointer-coarse:min-h-11 underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50'

/** What a row needs beside its matter. */
interface RowState {
  frame: 'page' | 'drawer'
  openId: string | undefined
  phone: boolean
  /** matters whose answer is kept until there is a connection */
  kept: ReadonlySet<string>
  now: number
}

/**
 * His list: the read's sentence, then one part per group with a row per matter, the minutes at the right. `readAt` is set
 * while the last read failed: the list stays, with its time, and what is counted turns grey, as it does while the
 * factory cannot check (`blindSince`).
 */
export function YoursList({
  frame = 'page',
  yours,
  openId,
  readAt,
  phone = false,
  now,
  macbookOpen = false,
}: {
  /** a phone's row "At the MacBook" stands open: the sitting's address leads here */
  macbookOpen?: boolean
  /** over another page a row opens its matter in the drawer (`drawer.tsx`), else on the page Yours */
  frame?: 'page' | 'drawer'
  yours: YoursModel
  openId: string | undefined
  readAt: number | null
  /** counts only what can be settled here, and keeps what needs the MacBook closed below */
  phone?: boolean
  now: number
}) {
  const f = useFormat()
  const small = usePhone()
  const { head, matters, blindSince } = yours
  const intake = yours.quarantined.length
  const old = readAt !== null || blindSince !== null
  const [entries] = useControl(outbox)
  const state: RowState = { frame, openId, phone, kept: new Set(entries.map((entry) => entry.matterId)), now }
  const sentence = phone ? head.here.sentence : head.sentence
  const macbook = matters.filter((matter) => matter.group === 'macbook')

  if (head.count === 0 && !old)
    return (
      <div className="flex min-w-0 max-w-3xl flex-col gap-4">
        <Sentence words={`${sentence}.`} old={false} />
        {frame === 'page' ? <SettledSection /> : null}
      </div>
    )

  return (
    <div className="flex min-w-0 max-w-3xl flex-col gap-4" data-testid="yours-list">
      {blindSince !== null ? (
        <p className="text-sm text-muted-foreground">I cannot check these since {f.time(new Date(blindSince))}</p>
      ) : null}
      {readAt !== null ? <p className="text-sm text-muted-foreground">Read at {f.time(new Date(readAt))}</p> : null}
      <Sentence words={(phone ? head.here.count : head.count) === 0 || phone ? `${sentence}.` : sentence} old={old} />
      {(phone ? PHONE_GROUPS : YOURS_GROUPS).map((group) => {
        const own = matters.filter((matter) => matter.group === group)
        if (own.length === 0) return null
        const summary = group === 'macbook' ? sittingWords(own) : null
        return (
          <Section key={group} title={GROUP_TITLE[group]} {...(summary === null ? {} : { summary })}>
            <Rows matters={own} state={state} />
            {group === 'macbook' ? <DoThemNow /> : null}
          </Section>
        )
      })}
      {phone && macbook.length > 0 ? (
        <Fold
          title={`At the MacBook, ${sittingWords(macbook)}`}
          defaultOpen={macbookOpen || macbook.some((matter) => openId !== undefined && matter.ids.includes(openId))}
        >
          <Rows matters={macbook} state={state} />
          {small ? null : <DoThemNow />}
        </Fold>
      ) : null}
      {frame === 'page' ? <SettledSection /> : null}
      <div className="flex flex-col gap-2 text-sm text-muted-foreground">
        {intake > 0 ? (
          <Link to="/needs-you" className={FOOT_LINK}>
            {intakeWords(intake)}
          </Link>
        ) : null}
        {frame === 'page' ? (
          <Link to="/needs-you" className={FOOT_LINK}>
            The page before this one
          </Link>
        ) : null}
      </div>
    </div>
  )
}

/** To the sitting, which starts afresh. A narrow window that is no phone has it too. */
function DoThemNow() {
  return (
    <Link
      to="/yours/sitting"
      data-peek="off"
      onClick={() => sitting.set(null)}
      className={cn(buttonVariants({ variant: 'primary' }), 'justify-self-start')}
    >
      <PlayIcon />
      Do them now
    </Link>
  )
}

function Rows({ matters, state }: { matters: readonly Matter[]; state: RowState }) {
  return (
    <DividedList padding="none">
      {matters.map((matter) => (
        <DividedItem key={matter.id}>
          <Row matter={matter} state={state} />
          {state.phone && matter.kind === 'decision' && !state.kept.has(matter.id) ? (
            <RowAnswer matterId={matter.id} decisionId={matter.id} />
          ) : null}
        </DividedItem>
      ))}
    </DividedList>
  )
}

/** A Decision with two short options is answered where it stands. */
function RowAnswer({ matterId, decisionId }: { matterId: string; decisionId: string }) {
  const { data } = useDecision(decisionId)
  const act = useAnswer(matterId, { onDone: () => undefined })
  if (!data || !answeredInRow(data.options.map((option) => option.label))) return null
  const recommended = optionIndex(data.options, data.recommendation)
  return (
    <div className="grid gap-1 px-2 pt-1 pb-3">
      <div className="grid grid-cols-2 gap-2" data-testid="row-answer">
        {data.options.map((option, index) => (
          <Button
            key={option.label}
            variant={index === recommended ? 'primary' : 'secondary'}
            disabled={act.pending}
            onClick={() =>
              act.send({ type: 'decision', id: decisionId, answer: option.label, note: '' }, `Stored: ${option.label}`)
            }
          >
            {option.label}
          </Button>
        ))}
      </div>
      {act.error ? <p className="text-sm text-muted-foreground">{act.error}</p> : null}
    </div>
  )
}

/** A matter: the act, one line, an end within a day in amber with its time, the minutes at the right. */
function Row({ matter, state }: { matter: Matter; state: RowState }) {
  const { frame, openId, kept, now } = state
  const open = openId !== undefined && matter.ids.includes(openId)
  const f = useFormat()
  return (
    <Link
      {...(frame === 'page'
        ? {
            ...pageLink(matter.id),
            // Back from a matter opened here is the browser's: it returns to this list at this place
            state: (prior: object) => ({ ...prior, fromList: true }),
          }
        : { ...drawerLink(matter.id), replace: true })}
      data-keynav=""
      aria-current={open ? 'page' : undefined}
      className={cn(
        'flex min-h-11 gap-4 py-3 outline-none',
        // the drawer's padding leaves room for a ground past the words, which stand flush with the sentence; the page's
        // list scrolls in its own pane, which would cut that ground's ring
        frame === 'drawer'
          ? 'relative before:absolute before:-inset-x-2 before:inset-y-0 before:rounded-md focus-visible:before:ring-2 focus-visible:before:ring-ring focus-visible:before:ring-inset'
          : 'rounded-md px-2 focus-visible:ring-3 focus-visible:ring-ring/50',
        frame === 'drawer' ? open && 'before:bg-accent' : open && 'bg-accent',
        frame === 'drawer' ? 'hover:before:bg-accent' : 'hover:bg-accent',
      )}
    >
      {/* over the drawer's ground, which is positioned */}
      <span className="relative grid min-w-0 flex-1 gap-1">
        <span className="font-medium wrap-anywhere">{matter.act}</span>
        <span className="line-clamp-2 text-sm text-muted-foreground">{matterLine(matter)}</span>
        {kept.has(matter.id) ? <span className="text-sm">Goes when you are back online</span> : null}
        {matter.endsAt !== null && endsSoon(matter, now) ? (
          <span>
            <Lozenge tone="warn">{`Ends ${f.time(new Date(matter.endsAt))}`}</Lozenge>
          </span>
        ) : null}
      </span>
      <span className="relative shrink-0 text-sm text-muted-foreground tabular-nums">
        {matter.minutes === null ? 'no time' : `${matter.minutes} min`}
      </span>
    </Link>
  )
}

/** The largest line of the page. */
function Sentence({ words, old }: { words: string; old: boolean }) {
  return (
    <p
      className={cn('text-2xl font-semibold tracking-tight text-balance', old && 'text-muted-foreground')}
      data-testid="yours-sentence"
    >
      {words.replace(/(\d+) /g, '$1\u00a0')}
    </p>
  )
}
