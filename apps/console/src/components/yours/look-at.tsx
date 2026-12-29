import { LOOK_AT_FIVE, type LookAtEntry, type LookAtModel } from '@software-factory/contract'
import { planPage } from '@/lib/plan-page'
import {
  ArrowSquareOutIcon,
  CheckCircleIcon,
  FileTextIcon,
  FlagIcon,
  type Icon,
  ImageIcon,
} from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { notify, useNow } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { Section } from 'basalt-ui/page'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Button, buttonVariants } from 'basalt-ui/ui/button'
import { Lightbox } from 'basalt-ui/ui/lightbox'
import { Sheet, SheetContent } from 'basalt-ui/ui/sheet'
import { type MouseEvent, type ReactNode, useState } from 'react'
import { Part } from '@/components/overview/part'
import { AskAbout } from '@/components/talk/ask-about'
import { PlanDetailBody } from '@/components/pulse/plan-detail'
import { ROW_LINK } from '@/components/pulse/list-card'
import { markLooked } from '@/lib/api'
import { rereadLookAt, useLookAtQuery } from '@/queries/look-at'
import { Ago } from '@/components/issue/ago'
import { useAwaySince } from '@/lib/away'
import type { Reading } from '@/lib/sealed'
import { webAddress } from '@/lib/shipped'

const KIND_ICON: Record<LookAtEntry['kind'], Icon> = {
  answer: CheckCircleIcon,
  plan: FlagIcon,
  document: FileTextIcon,
  result: ImageIcon,
}

const LINK =
  'inline-flex min-h-6 items-center self-start rounded-sm underline underline-offset-4 focus-ring pointer-coarse:min-h-11'

/** How large a cut picture is drawn against its own pixels: never smaller than this. */
const CUT_SCALE = 0.6

/**
 * The part of a picture that fits the box, drawn at `CUT_SCALE` of its own size and filled to the box's width, never
 * shrunk to show the whole frame.
 */
function Cut({ src, tall, onError }: { src: string; tall?: boolean | undefined; onError: () => void }) {
  const [width, setWidth] = useState<number | null>(null)
  return (
    <span
      className={cn('block w-full overflow-hidden rounded-md border border-border bg-muted', tall ? 'h-40' : 'h-22')}
    >
      <img
        src={src}
        alt=""
        loading="lazy"
        onError={onError}
        onLoad={(event) => setWidth(event.currentTarget.naturalWidth * CUT_SCALE)}
        {...(width === null ? {} : { style: { width } })}
        className="min-w-full max-w-none"
      />
    </span>
  )
}

/** The picture of an entry, else the icon of its kind; a picture that is gone shows the icon. */
function Thumb({ entry, large, tall }: { entry: LookAtEntry; large?: boolean; tall?: boolean }) {
  const [failed, setFailed] = useState(false)
  const KindIcon = KIND_ICON[entry.kind]
  // a picture and an icon stand in the same box; on a narrow page a card's is low
  const box = large
    ? 'h-32 min-h-0 w-full overflow-hidden rounded-md bg-muted @regular:aspect-video @regular:h-auto'
    : 'h-22 w-full'
  if (entry.picture && !failed && !large) return <Cut src={entry.picture} tall={tall} onError={() => setFailed(true)} />
  if (entry.picture && !failed)
    return (
      <span className={cn('flex items-center justify-center', box)}>
        <img
          src={entry.picture}
          alt=""
          loading="lazy"
          onError={() => setFailed(true)}
          className="h-auto max-h-full w-auto max-w-full rounded-md border border-border"
        />
      </span>
    )
  return (
    <span aria-hidden className={cn('flex items-center justify-center rounded-md bg-muted text-muted-foreground', box)}>
      <KindIcon className={large ? 'size-8' : 'size-5'} />
    </span>
  )
}

const forget = (id: string) =>
  markLooked(id)
    .then(rereadLookAt)
    .catch((error: unknown) =>
      notify('error', {
        title: 'Not marked as looked at',
        message: error instanceof Error ? error.message : String(error),
      }),
    )

/** A modified click keeps the browser's own way: a new tab. */
const own = (event: MouseEvent): boolean => !(event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0)

/**
 * What a click on an entry opens: the document's page, a plan's card beside the page, a shipped picture large with the real
 * page beside it, or the Issue. Opening marks it looked at.
 */
function useOpening(readAt: string) {
  // the reading's time is kept with the entry: the list is read again while the picture is open
  const [opened, setPicture] = useState<{ entry: LookAtEntry; at: string } | null>(null)
  const picture = opened?.entry ?? null
  const [plan, setPlan] = useState<LookAtEntry | null>(null)
  const now = useNow(60_000)
  const real = webAddress(picture?.look ?? null)

  const link = (entry: LookAtEntry, opened: () => void, children: ReactNode, className: string) => {
    const onClick = (event: MouseEvent, show?: () => void) => {
      if (!own(event)) return
      opened()
      void forget(entry.id)
      if (show) {
        event.preventDefault()
        show()
      }
    }
    if (entry.address.startsWith('/artifacts/'))
      return (
        <Link
          to="/artifacts/$id"
          params={{ id: entry.id }}
          data-keynav=""
          // the side panel would take the click and marks nothing opened: the document's own page does
          data-peek="off"
          className={className}
          onClick={onClick}
        >
          {children}
        </Link>
      )
    if (entry.kind === 'plan')
      return (
        <Link
          {...planPage(entry.id)}
          data-keynav=""
          className={className}
          onClick={(event) => onClick(event, () => setPlan(entry))}
        >
          {children}
        </Link>
      )
    // the picture's own address: a link to the Issue is taken by the shell's side panel before this click is seen
    if (entry.picture)
      return (
        <a
          href={entry.picture}
          data-keynav=""
          className={className}
          onClick={(event) => onClick(event, () => setPicture({ entry, at: readAt }))}
        >
          {children}
        </a>
      )
    return (
      <Link
        to="/issues/$id"
        params={{ id: entry.address.replace('/issues/', '') }}
        data-keynav=""
        data-peek="off"
        className={className}
        onClick={(event) => onClick(event)}
      >
        {children}
      </Link>
    )
  }

  const surfaces = (
    <>
      <Lightbox
        label={picture?.title ?? 'Picture'}
        items={
          picture?.picture
            ? [{ src: picture.picture, alt: `Picture of ${picture.title}`, caption: picture.line || picture.title }]
            : []
        }
        index={0}
        onIndexChange={() => {}}
        open={picture !== null}
        onOpenChange={(open) => !open && setPicture(null)}
        actions={
          <>
            {opened && picture ? (
              <AskAbout
                label={picture.title}
                value={picture.line || picture.title}
                read="look-at"
                args={['--seen', 'true']}
                at={opened.at}
                address="/results"
              />
            ) : null}
            {real ? (
              <a
                href={real}
                target="_blank"
                rel="noreferrer"
                className={buttonVariants({ variant: 'secondary', size: 'sm' })}
              >
                <ArrowSquareOutIcon aria-hidden />
                Open the real page
              </a>
            ) : null}
          </>
        }
      />
      <Sheet open={plan !== null} onOpenChange={(open) => !open && setPlan(null)}>
        {plan ? (
          <SheetContent title={plan.title}>
            <PlanDetailBody plan={plan.id} now={now} missing={<PlanWords entry={plan} />} />
          </SheetContent>
        ) : null}
      </Sheet>
    </>
  )
  return { link, surfaces }
}

const NONE: LookAtModel = { at: '', entries: [], more: 0, minutes: 0 }

/** An opened entry stays where it stands until the page is left; every newer read shows around it. */
function useKept(model: LookAtModel = NONE, limit?: number) {
  const [opened, setOpened] = useState<readonly { entry: LookAtEntry; place: number }[]>([])
  const entries = [...model.entries]
  for (const { entry, place } of opened.toSorted((a, b) => a.place - b.place))
    if (!entries.some((one) => one.id === entry.id)) entries.splice(place, 0, entry)
  const listed = entries.slice(0, limit ?? entries.length)
  const shown: LookAtModel = {
    ...model,
    entries: listed,
    more: model.more + entries.length - listed.length,
    minutes: limit === undefined ? listed.reduce((sum, one) => sum + (one.minutes ?? 0), 0) : model.minutes,
  }
  const keep = (entry: LookAtEntry) => {
    const place = listed.findIndex((one) => one.id === entry.id)
    setOpened((before) => (before.some((one) => one.entry.id === entry.id) ? before : [...before, { entry, place }]))
  }
  return { shown, keep }
}

/** A plan the roadmap has no card of (closed by the owner, or of a work project): what the list knows, and its page. */
function PlanWords({ entry }: { entry: LookAtEntry }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 p-4 text-sm">
      {entry.line === '' ? null : <p>{entry.line}</p>}
      <Link {...planPage(entry.id)} className={LINK}>
        Open the plan
      </Link>
    </div>
  )
}

/** A result with no plan is titled by its product: once is enough. */
const productWords = (entry: LookAtEntry): string | null => (entry.product === entry.title ? null : entry.product)

/** "argo · 5 min ago · 4 min": the product once, when it came out, a document's reading time kept on one line. */
function Meta({ entry, now }: { entry: LookAtEntry; now: number }) {
  const product = productWords(entry)
  return (
    <span className="text-xs text-muted-foreground tabular-nums">
      {product === null ? null : `${product} · `}
      {/* above the row's overlay, so its hover says the absolute time */}
      <Ago iso={entry.at} now={now} className="relative" />
      {entry.minutes === null ? null : <span className="whitespace-nowrap">{` · ${entry.minutes} min`}</span>}
    </span>
  )
}

function Rows({ model }: { model: LookAtModel }) {
  const now = useNow(60_000)
  const { shown, keep } = useKept(model, LOOK_AT_FIVE)
  const { link, surfaces } = useOpening(model.at)
  return (
    <Section
      title="Look at"
      end={
        <Link to="/results" className={LINK}>
          {shown.more > 0 ? `${shown.more} more` : 'All results'}
        </Link>
      }
    >
      {shown.entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing new to look at.</p>
      ) : (
        <ScrollArea orientation="horizontal">
          <ul aria-label="Look at" className="flex gap-3 text-sm">
            {shown.entries.map((entry) => (
              <li key={entry.id} className="relative flex w-44 min-w-0 shrink-0 grow flex-col gap-1">
                <Thumb entry={entry} />
                {link(
                  entry,
                  () => keep(entry),
                  <span className="line-clamp-2 font-medium">{entry.title}</span>,
                  cn(ROW_LINK, 'hover:underline'),
                )}
                {entry.line === '' ? null : <span className="line-clamp-2">{entry.line}</span>}
                <Meta entry={entry} now={now} />
              </li>
            ))}
          </ul>
        </ScrollArea>
      )}
      {surfaces}
    </Section>
  )
}

/** At most five things to look at, as cut pictures side by side. */
export function LookAtBlock({ reading }: { reading: Reading<LookAtModel> }) {
  return (
    <div data-shot="look-at" data-slot-id="look" className="min-w-0">
      <Part name="look" reading={reading} height={176}>
        {(model) => <Rows model={model} />}
      </Part>
    </div>
  )
}

/** How many pictures "What came out" shows before "N more". */
const LOOK_SHOWN = 5

/** One entry as a cut picture with its title and where it came from. */
function Card({
  entry,
  now,
  onOpen,
  link,
}: {
  entry: LookAtEntry
  now: number
  onOpen: () => void
  link: ReturnType<typeof useOpening>['link']
}) {
  return (
    <li className="relative flex min-w-0 flex-col gap-1">
      <Thumb entry={entry} tall />
      {link(
        entry,
        onOpen,
        <span className="line-clamp-2 text-sm">{entry.title}</span>,
        cn(ROW_LINK, 'hover:underline'),
      )}
      <Meta entry={entry} now={now} />
    </li>
  )
}

/**
 * What is new to look at on "What came out": five cut pictures, the rest behind "N more", and what he opened in the last
 * seven days behind "Seen". Opening one marks it looked at, and it stays where it is until the page is left.
 */
export function LookSection() {
  const since = useAwaySince()
  const query = useLookAtQuery({ all: 'true', ...(since ? { since } : {}) })
  const [seenOpen, setSeenOpen] = useState(false)
  const seen = useLookAtQuery({ seen: 'true' })
  const [every, setEvery] = useState(false)
  const fresh = useKept(query.data)
  const old = useKept(seen.data)
  const now = useNow(60_000)
  const { link, surfaces } = useOpening(fresh.shown.at)
  const older = useOpening(old.shown.at)
  if (!query.data) return query.isError ? <p className="text-sm text-muted-foreground">Look at was not read.</p> : null
  const all = fresh.shown.entries
  const shown = every ? all : all.slice(0, LOOK_SHOWN)
  const grid = 'grid min-w-0 grid-cols-2 gap-4 @regular:grid-cols-3 @wide:grid-cols-5'
  return (
    <Section
      title="Look at"
      end={
        all.length > LOOK_SHOWN ? (
          <Button variant="ghost" size="sm" aria-expanded={every} onClick={() => setEvery(!every)}>
            {every ? 'Fewer' : `${all.length - LOOK_SHOWN} more`}
          </Button>
        ) : undefined
      }
    >
      {all.length === 0 ? <p className="text-sm text-muted-foreground">Nothing new to look at.</p> : null}
      <ul aria-label="Look at" className={grid}>
        {shown.map((entry) => (
          <Card key={entry.id} entry={entry} now={now} onOpen={() => fresh.keep(entry)} link={link} />
        ))}
      </ul>
      {seen.isError && !seen.data ? (
        <p className="text-sm text-muted-foreground">What you saw could not be read.</p>
      ) : null}
      {old.shown.entries.length > 0 ? (
        <>
          <Button
            variant="ghost"
            size="sm"
            className="self-start"
            aria-expanded={seenOpen}
            onClick={() => setSeenOpen(!seenOpen)}
          >
            Seen in seven days: {old.shown.entries.length}
          </Button>
          {seenOpen ? (
            <ul aria-label="Seen" className={grid}>
              {old.shown.entries.map((entry) => (
                <Card key={entry.id} entry={entry} now={now} onOpen={() => old.keep(entry)} link={older.link} />
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
      {surfaces}
      {older.surfaces}
    </Section>
  )
}
