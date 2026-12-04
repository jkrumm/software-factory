import { EyeIcon, PushPinIcon, PushPinSlashIcon } from '@phosphor-icons/react'
import { type Action, RowList, type RowListProps } from 'basalt-ui/cards'
import { Button } from 'basalt-ui/ui/button'
import { EmptyState } from '@/components/page'
import { useState } from 'react'
import { subjectLink } from '@/components/reading/links'
import { Endeavours } from '@/components/reading/endeavours'
import { ageWords } from '@/lib/age'
import { type CollectionEntry, HIDDEN_WORDS } from '@/lib/artifacts'
import { ARTIFACT_KIND_LABEL } from '@/lib/needs'
import {
  type Changed,
  collectionKey,
  type Dated,
  type Endeavour,
  type Period,
  PERIODS,
  periodOf,
  type Subject,
} from '@/lib/reading-list'

type RowListItem = RowListProps['items'][number]

/** A changed item as the list shows it: `read` once the reader has opened it in this visit. */
export type ChangedRow = Changed & { read: boolean }

/** How many of "Earlier" are drawn until the reader asks for more. */
const EARLIER_STEP = 30
/** How many changes show before "Show more": the sections under Changed stay on the first screen. */
const CHANGED_FIRST = 8

const titleOf = (subject: Subject): string =>
  subject.kind === 'artifact' ? subject.row.artifact.title : subject.entry.collection.title

const pages = (n: number): string => `${n} ${n === 1 ? 'page' : 'pages'}`

/** What the subject is and where: its kind, its project. */
function aboutWords(subject: Subject): string {
  if (subject.kind === 'collection')
    return `Collection · ${subject.entry.collection.repo} · ${pages(subject.entry.collection.memberCount)}`
  const { artifact, project } = subject.row
  return [ARTIFACT_KIND_LABEL[artifact.kind] ?? artifact.kind, project].filter(Boolean).join(' · ')
}

const age = (at: number, now: number): string => ageWords(Math.max(0, now - at))

function changedRowItem({ subject, words, at, read }: ChangedRow, now: number): RowListItem {
  return {
    key: subject.key,
    label: titleOf(subject),
    // an opened item keeps what changed in it, marked Read
    detail: `${read ? (words === 'New' ? 'Read' : `Read · ${words}`) : words} · ${aboutWords(subject)}`,
    value: age(at, now),
    href: subjectLink(subject),
  }
}

function shelfWords(entry: CollectionEntry): string {
  const changes = entry.collection.changedSinceSeen
  if (changes.seenAt === null) return 'Not opened yet'
  const n = changes.changes.length
  if (n === 0) return 'Nothing new'
  return n === 1 ? (changes.changes[0]?.text ?? '1 change') : `${n} changes: ${changes.changes[0]?.text ?? ''}`
}

export interface ReadingListProps {
  now: number
  loading: boolean
  changed: readonly ChangedRow[]
  endeavours: readonly Endeavour[] | undefined
  endeavoursFailed: boolean
  shelves: readonly CollectionEntry[]
  dated: readonly Dated[]
  /** how many artifacts the default view leaves out; 0 with Show all */
  left: number
  /** the filters set, in words (`project argo`) */
  filtersWords: string
  /** clears the page's filters; undefined while none is set */
  onClearFilters?: (() => void) | undefined
  onMarkRead: (key: string) => void
  onPin: (id: string, pinned: boolean) => void
}

/** The left column of Reading: what changed, the endeavours, the pinned shelves, then everything else by date. */
export function ReadingList({
  filtersWords,
  now,
  loading,
  changed,
  endeavours,
  endeavoursFailed,
  shelves,
  dated,
  left,
  onMarkRead,
  onPin,
  onClearFilters,
}: ReadingListProps) {
  const [earlier, setEarlier] = useState(EARLIER_STEP)
  const [more, setMore] = useState(CHANGED_FIRST)
  const shownChanged = changed.slice(0, more)
  // an empty list says why: the filters when one is set, else what would fill it. It is passed only when there is
  // nothing: with a string phase the card draws it over the rows (upstream:issue_4863)
  const none = (cause: string) =>
    onClearFilters
      ? { empty: { cause: 'Nothing here passes the filters.', filtered: { reset: onClearFilters } } }
      : { empty: { cause } }
  const phase = loading ? 'loading' : 'ready'
  const unread = new Set(changed.filter((row) => !row.read).map((row) => row.subject.key))
  const markRead: Action<RowListItem> = {
    id: 'read',
    label: 'Mark read',
    icon: EyeIcon,
    enabled: (item) => unread.has(item.key ?? ''),
    run: (item) => onMarkRead(item.key ?? ''),
  }
  const pin = (id: 'pin' | 'unpin'): Action<RowListItem> => ({
    id,
    label: id === 'pin' ? 'Pin' : 'Unpin',
    icon: id === 'pin' ? PushPinIcon : PushPinSlashIcon,
    enabled: (item) => item.key?.startsWith('c:') === true,
    run: (item) => onPin((item.key ?? '').slice(2), id === 'pin'),
  })
  const byPeriod = new Map<Period, Dated[]>(PERIODS.map((period) => [period, []]))
  for (const item of dated) byPeriod.get(periodOf(item.at, now))?.push(item)

  const purpose = (
    <p data-testid="page-purpose" className="px-1 text-sm text-foreground/75">
      What changed since you looked, and what is there to read?
    </p>
  )
  // the filters hide everything: one statement, not the same cause in four cards
  if (onClearFilters && !loading && changed.length + shelves.length + dated.length + (endeavours?.length ?? 0) === 0)
    return (
      <div className="flex flex-col gap-3">
        {purpose}
        <EmptyState
          tier="section"
          cause={`Nothing passes the filters: ${filtersWords}.`}
          filtered={{ reset: onClearFilters }}
        />
      </div>
    )

  return (
    <div className="flex flex-col gap-3">
      {purpose}
      <div className="flex flex-col gap-1">
        <RowList
          title="Changed since you looked"
          lines={2}
          phase={phase}
          {...(changed.length === 0 ? none('Nothing changed. New and revised artifacts show here.') : {})}
          bodyRows={loading ? CHANGED_FIRST : Math.max(1, shownChanged.length)}
          items={shownChanged.map((row) => changedRowItem(row, now))}
          actions={[markRead]}
          inlineActions={1}
        />
        {shownChanged.length < changed.length ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => setMore(changed.length)}>
            Show {changed.length - shownChanged.length} more
          </Button>
        ) : null}
      </div>
      <Endeavours items={endeavours} failed={endeavoursFailed} filtered={onClearFilters !== undefined} />
      <RowList
        title="Shelves"
        lines={2}
        phase={phase}
        {...(shelves.length === 0 ? none('No pinned collection. Pin one from its page.') : {})}
        bodyRows={Math.max(1, shelves.length)}
        items={shelves.map((entry): RowListItem => ({
          key: collectionKey(entry.collection.id),
          label: entry.collection.title,
          detail: `${pages(entry.collection.memberCount)} · ${shelfWords(entry)}`,
          ...(entry.collection.lastChange ? { value: age(Date.parse(entry.collection.lastChange), now) } : {}),
          href: subjectLink({ kind: 'collection', id: entry.collection.id }),
        }))}
        actions={[pin('unpin')]}
      />
      {PERIODS.map((period) => {
        const all = byPeriod.get(period) ?? []
        if (all.length === 0 && (loading || period !== 'This week')) return null
        const shown = period === 'Earlier' ? all.slice(0, earlier) : all
        return (
          <div key={period} className="flex flex-col gap-1">
            <RowList
              title={period === 'This week' ? 'All: this week' : `All: ${period.toLowerCase()}`}
              lines={2}
              phase={phase}
              {...(shown.length === 0 ? none('Nothing filed this week.') : {})}
              bodyRows={Math.max(1, shown.length)}
              items={shown.map(({ subject, at, hidden }): RowListItem => ({
                key: subject.key,
                label: titleOf(subject),
                detail: [aboutWords(subject), hidden ? HIDDEN_WORDS[hidden] : null].filter(Boolean).join(' · '),
                value: age(at, now),
                href: subjectLink(subject),
              }))}
              actions={[pin('pin')]}
            />
            {shown.length < all.length ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => setEarlier((n) => n + EARLIER_STEP)}>
                Show {Math.min(EARLIER_STEP, all.length - shown.length)} more
              </Button>
            ) : null}
          </div>
        )
      })}
      {left > 0 ? (
        <p className="px-1 text-xs text-muted-foreground">
          {left} {left === 1 ? 'artifact' : 'artifacts'} of finished or replaced work left out. Show all brings them
          back.
        </p>
      ) : null}
    </div>
  )
}
