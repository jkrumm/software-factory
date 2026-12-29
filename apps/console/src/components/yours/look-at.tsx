import { LOOK_AT_FIVE, type LookAtEntry, type LookAtModel } from '@software-factory/contract'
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
import { DividedItem, DividedList } from 'basalt-ui/page'
import { buttonVariants } from 'basalt-ui/ui/button'
import { Lightbox } from 'basalt-ui/ui/lightbox'
import { Sheet, SheetContent } from 'basalt-ui/ui/sheet'
import { type MouseEvent, type ReactNode, useState } from 'react'
import { Part } from '@/components/overview/part'
import { AskAbout } from '@/components/talk/ask-about'
import { PlanDetailBody } from '@/components/pulse/plan-detail'
import { ROW_LINK } from '@/components/pulse/list-card'
import { markLooked } from '@/lib/api'
import { rereadLookAt } from '@/queries/look-at'
import { Ago } from '@/components/issue/ago'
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

/** The small picture at its own proportions, else the icon of its kind; a picture that is gone shows the row without one. */
function Thumb({ entry, large }: { entry: LookAtEntry; large?: boolean }) {
  const [failed, setFailed] = useState(false)
  const KindIcon = KIND_ICON[entry.kind]
  // a picture and an icon stand in the same box; on a narrow page a card's is low
  const box = large
    ? 'h-32 min-h-0 w-full overflow-hidden rounded-md bg-muted @regular:aspect-video @regular:h-auto'
    : 'h-12 w-19 shrink-0'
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

const PLAN_ADDRESS = /^\/projects\/([^/]+)\/plan$/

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
    const project = PLAN_ADDRESS.exec(entry.address)?.[1]
    if (project !== undefined)
      return (
        <Link
          to="/projects/$name/plan"
          params={{ name: project }}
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
                address="/look"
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

/** An opened entry stays where it stands until the page is left; every newer read shows around it. */
function useKept(model: LookAtModel, limit?: number) {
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
  const project = PLAN_ADDRESS.exec(entry.address)?.[1]
  return (
    <div className="flex min-w-0 flex-col gap-2 p-4 text-sm">
      {entry.line === '' ? null : <p>{entry.line}</p>}
      {project ? (
        <Link to="/projects/$name/plan" params={{ name: project }} className={LINK}>
          Open the project's plan
        </Link>
      ) : null}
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
  if (shown.entries.length === 0)
    return (
      <p className="text-muted-foreground">
        Nothing new to look at.{' '}
        <Link to="/look" className={LINK}>
          All results
        </Link>
      </p>
    )
  return (
    <>
      <DividedList label="Look at" padding="compact">
        {shown.entries.map((entry) => (
          <DividedItem key={entry.id} className="relative flex min-w-0 items-center gap-3">
            <Thumb entry={entry} />
            <span className="flex min-w-0 grow flex-col">
              {link(
                entry,
                () => keep(entry),
                // with no second line, the title is the whole sentence
                <span className={cn('font-medium', entry.line === '' ? 'line-clamp-3' : 'line-clamp-1')}>
                  {entry.title}
                </span>,
                cn(ROW_LINK, 'hover:underline after:-inset-x-2'),
              )}
              {entry.line === '' ? null : <span className="line-clamp-3">{entry.line}</span>}
              <Meta entry={entry} now={now} />
            </span>
          </DividedItem>
        ))}
      </DividedList>
      <Link to="/look" className={LINK}>
        {shown.more > 0 ? `${shown.more} more` : 'All results'}
      </Link>
      {surfaces}
    </>
  )
}

/** The first slot of the Overview's right column: at most five things to look at. */
export function LookAtBlock({ reading }: { reading: Reading<LookAtModel> }) {
  return (
    <div data-shot="look-at" className="min-w-0">
      <Part name="look" reading={reading} height={220} className="flex flex-col gap-3 text-sm">
        {(model) => <Rows model={model} />}
      </Part>
    </div>
  )
}

/** The larger cards of `/look`, newest first; `small` for what he has looked at. */
export function LookCards({
  model,
  label,
  small,
  head,
  empty,
}: {
  model: LookAtModel
  label: string
  small?: boolean
  /** what stands over the cards, counted from the ones on screen, and in their place when there is none */
  head?: (shown: LookAtModel) => ReactNode
  empty?: ReactNode
}) {
  const now = useNow(60_000)
  const { shown, keep } = useKept(model)
  const { link, surfaces } = useOpening(model.at)
  // by what is on screen, not by the last read: the one he opened keeps its picture or card until he leaves
  if (shown.entries.length === 0) return empty
  return (
    <>
      {head?.(shown)}
      <ul
        aria-label={label}
        className={cn(
          'grid min-w-0 grid-cols-1 gap-6 @regular:grid-cols-2',
          small ? '@wide:grid-cols-5' : '@wide:grid-cols-4',
        )}
      >
        {shown.entries.map((entry) => (
          <li key={entry.id} className="relative flex min-w-0 flex-col gap-2 p-2">
            <Thumb entry={entry} large />
            <span className="min-w-0">
              {link(
                entry,
                () => keep(entry),
                <span className={cn('text-sm font-semibold', entry.line === '' ? 'line-clamp-5' : 'line-clamp-2')}>
                  {entry.title}
                </span>,
                cn(ROW_LINK, 'hover:underline'),
              )}
            </span>
            {entry.line === '' ? null : <span className="line-clamp-3 text-sm">{entry.line}</span>}
            <Meta entry={entry} now={now} />
          </li>
        ))}
      </ul>
      {surfaces}
    </>
  )
}
