import {
  ArrowRightIcon,
  ChatsIcon,
  ClockCounterClockwiseIcon,
  CopyIcon,
  FileTextIcon,
  FolderIcon,
  FoldersIcon,
  GitCommitIcon,
  HashIcon,
  KeyboardIcon,
  ListChecksIcon,
  MapPinIcon,
  PushPinIcon,
  RobotIcon,
  WarningIcon,
} from '@phosphor-icons/react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { linkOptions, useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
import type { NavTarget } from 'basalt-ui'
import { navTarget } from 'basalt-ui/router'
import { CommandPalette, type PaletteGroup, type PaletteRow } from 'basalt-ui/shell'
import { defaultRank } from 'basalt-ui/ui/combobox'
import { type ComponentProps, useMemo, useState, useSyncExternalStore } from 'react'
import type { FindHit, FindKind, FindView, IssueKind } from '@software-factory/contract'
import { KIND_ICON } from '@/components/kit/kind-badge'
import { asActions } from '@/components/acts/as-actions'
import { useActs } from '@/components/acts/context'
import { useThingActs } from '@/components/acts/use-thing-acts'
import { consoleCommands } from '@/lib/commands'
import { peekOf } from '@/lib/peek'
import { thingAt } from '@/lib/thing'
import { pinCollection } from '@/lib/api'
import {
  type CollectionEntry,
  contextActions,
  openAgain,
  placesFor,
  type OpenedDocument,
  type IssueEntry,
  type PaletteResult,
  searchPalette,
  fromWord,
  textScore,
  titleFor,
  type ViewFacts,
  viewOf,
  wordIn,
} from '@/lib/palette'
import { findRowId, previewFacts } from '@/lib/palette-preview'
import { PalettePreview } from '@/components/palette-preview'
import { collectionListQuery } from '@/queries/palette'
import { useIssue } from '@/queries/detail'
import { askable, useFind, useFindRefs } from '@/queries/find'
import { useNeeds, useOpenIssueCards } from '@/queries/needs'
import { readRecent, type RecentType } from '@/lib/recent'
import { libraryFilters, needsFilters } from '@/lib/filters'
import { format } from '@/lib/format'
import { plainDays, plainSentence } from '@/lib/library'
import { createTypedQuery } from '@/lib/typed-query'
import { SEARCH_MIN, useLibrary } from '@/queries/library'
import { useThreads } from '@/queries/threads'
import { STATE_LABELS } from '@software-factory/contract'

const KIND_WORD: Record<RecentType, string> = {
  issue: 'Issue',
  artifact: 'Artifact',
  collection: 'Collection',
  project: 'Project',
}

/** The page of a thing the palette lists; the shell records the visit as the address changes. */
const pageOf: Record<RecentType, (id: string) => NavTarget> = {
  issue: (id) => navTarget(linkOptions({ to: '/issues/$id', params: { id } })),
  artifact: (id) => navTarget(linkOptions({ to: '/artifacts/$id', params: { id } })),
  collection: (id) => navTarget(linkOptions({ to: '/artifacts/collections/$id', params: { id } })),
  project: (id) => navTarget(linkOptions({ to: '/projects/$name', params: { name: id } })),
}

type Commands = ReturnType<typeof consoleCommands>

/** The commands `groups` draws itself: listed, usable now and of no one area, named by the words. The list below drops them. */
const drawable = (commands: Commands, query: string, places: ReadonlySet<string>) =>
  query === ''
    ? []
    : commands.entries.flatMap((command) =>
        command.listed !== false &&
        command.area === undefined &&
        command.enabled?.() !== false &&
        typeof command.label === 'string' &&
        textScore(command.label, query) >= 200 &&
        // the place is listed already
        !places.has(command.id.replace(/^go\./, ''))
          ? [{ command, label: command.label }]
          : [],
      )

/**
 * The commands below the app's own groups: without the built-in group of the places, which repeats the "Go to" commands
 * with the Console's own keys, and without the ones drawn above.
 */
const commandRank =
  (commands: Commands): NonNullable<ComponentProps<typeof CommandPalette>['rank']> =>
  (query, items) => {
    const words = query.trim()
    const places = new Set(placesFor(words).map((place) => place.to))
    const above = new Set([
      ...drawable(commands, words, places).map(({ command }) => command.id),
      ...[...places].map((to) => `go.${to}`),
    ])
    return defaultRank(
      query,
      items.filter((item) => !item.id.startsWith('nav.') && !above.has(item.id)),
      // the shell's own commands come without an icon: their words would stand out of line with every other row
    ).map((item) => (item.icon === undefined ? { ...item, icon: KeyboardIcon } : item))
  }

const documentAt = (id: string, at: string | undefined): NavTarget =>
  navTarget(linkOptions({ to: '/artifacts/$id', params: { id }, search: at === undefined ? {} : { at } }))

const openedRow = (document: OpenedDocument): PaletteRow => ({
  id: document.id,
  title: document.title,
  icon: FileTextIcon,
  reference: document.where,
  detail: plainSentence(document.sentence),
  to: pageOf.artifact(document.id),
})

const KIND_GROUP: Record<FindKind, string> = {
  chat: 'Chats',
  change: 'Changes',
  product: 'Products',
  plan: 'Plans',
  document: 'Documents',
  agent: STATE_LABELS.atWork,
}

const KIND_FOUND: Record<FindKind, PaletteRow['icon']> = {
  chat: ChatsIcon,
  change: GitCommitIcon,
  product: FolderIcon,
  plan: ListChecksIcon,
  document: FileTextIcon,
  agent: RobotIcon,
}

/** Where a found thing opens: a chat at its message or notes, a document at the word, a plan in its project. */
function foundTo(hit: FindHit, query: string): NavTarget {
  if (hit.kind === 'chat')
    return navTarget(
      linkOptions({
        to: '/chats/$id',
        params: { id: hit.ref },
        search:
          hit.where === 'notes' ? { tab: 'notes' as const } : hit.message === null ? {} : { at: String(hit.message) },
      }),
    )
  if (hit.kind === 'change') return pageOf.issue(hit.ref)
  if (hit.kind === 'product') return navTarget(linkOptions({ to: '/products/$name', params: { name: hit.ref } }))
  if (hit.kind === 'plan') return pageOf.project(hit.ref.split('/')[0] ?? hit.ref)
  if (hit.kind === 'document')
    return documentAt(hit.ref, hit.quote ?? (hit.where === 'text' ? wordIn(hit.passage, query) : undefined))
  return navTarget(linkOptions({ to: '/agents/$id', params: { id: hit.ref } }))
}

function foundRow(hit: FindHit, query: string, names: ReadonlyMap<string, string>): PaletteRow {
  const passage = hit.passage === '' ? '' : plainDays(fromWord(hit.passage, query))
  const product = names.get(hit.product ?? '') ?? hit.product ?? ''
  const when = hit.at === null ? null : format.date(new Date(hit.at), 'day')
  const facts = [passage, hit.kind === 'document' ? null : hit.state, when].filter(Boolean).join(' · ')
  return {
    id: findRowId(hit),
    title: titleFor(hit.title, passage, query),
    icon: KIND_FOUND[hit.kind],
    // the column beside the title is narrow: the product alone there, or the change's number
    reference: hit.kind === 'change' ? `#${hit.ref}` : hit.kind === 'product' ? hit.state : product,
    ...(facts === '' || hit.kind === 'product' ? {} : { detail: facts }),
    to: foundTo(hit, query),
  }
}

/** What the server answered for the typed words; `away` when it did not, `view` then possibly the last words'. */
interface Found {
  view: FindView | undefined
  away: boolean
}

/** The found things in the server's order, a group a kind, and the way to all documents. */
function foundGroups(query: string, found: Found, names: ReadonlyMap<string, string>): PaletteGroup[] {
  if (!askable(query)) return []
  const hits = found.view?.results ?? []
  const unread = found.away ? ['find'] : (found.view?.unread ?? [])
  const groups = [...new Set(hits.map((hit) => hit.kind))].map((kind) => ({
    label: KIND_GROUP[kind],
    rows: hits.filter((hit) => hit.kind === kind).map((hit) => foundRow(hit, query, names)),
  }))
  const away: PaletteRow[] = unread.map((kind) => ({
    id: `unread-${kind}`,
    title: kind === 'chat' ? 'The chat search does not answer' : 'Find does not answer',
    icon: WarningIcon,
    to: navTarget(linkOptions({ to: kind === 'chat' ? '/chats' : '/documents' })),
  }))
  const all: PaletteRow = {
    id: 'all-results',
    title: 'All documents with these words',
    icon: ArrowRightIcon,
    to: navTarget(linkOptions({ to: '/documents', ...libraryFilters.field.q.link(query) })),
  }
  return [
    { label: 'Not read', rows: away },
    ...groups,
    { label: 'Documents by text', rows: query.length >= SEARCH_MIN ? [all] : [] },
  ]
}

/** The listed things as the palette's groups, in the order drawn: Enter takes the first row of the first one. */
function groupsOf(
  query: string,
  result: PaletteResult,
  pageRow: (entry: PaletteResult['context'][number]) => PaletteRow,
  shown: {
    again: readonly OpenedDocument[]
    found: Found
    names: ReadonlyMap<string, string>
    recentTitles: ReadonlyMap<string, FindHit>
  },
  commands: readonly PaletteRow[],
): PaletteGroup[] {
  const issue = (number: number, title: string, kind: string | null): PaletteRow => ({
    id: String(number),
    title: titleFor(title, '', query),
    icon: KIND_ICON[kind as IssueKind] ?? HashIcon,
    reference: `#${number}`,
    kind: 'Change',
    to: pageOf.issue(String(number)),
  })
  const page: PaletteGroup = { label: 'This page', rows: result.context.map(pageRow) }
  const places: PaletteGroup = {
    label: 'Places',
    rows: result.places.map((place) => ({
      id: `place-${place.to}`,
      title: place.name,
      icon: MapPinIcon,
      kind: 'Place',
      to: navTarget(linkOptions({ to: place.to })),
    })),
  }
  // on an empty query the actions on this page lead the recent things; on words the places and acts do
  const typed = query !== ''
  const opened = new Set(shown.again.map((document) => document.id))
  const openNumber = result.openNumber
  const found = shown.found.view?.results.some((hit) => hit.kind === 'change' && hit.ref === String(openNumber))
  return [
    {
      label: 'Open change',
      rows: openNumber === null || found ? [] : [issue(openNumber, `Open change #${openNumber}`, null)],
    },
    places,
    { label: 'Commands', rows: [...commands] },
    { label: 'Open again', rows: typed ? [] : shown.again.map(openedRow) },
    {
      label: 'Recent',
      rows: result.recent
        .filter((entry) => entry.type !== 'artifact' || !opened.has(entry.id))
        .map((entry) => ({
          id: `${entry.type}-${entry.id}`,
          title: shown.recentTitles.get(entry.id)?.title ?? entry.title,
          icon: ClockCounterClockwiseIcon,
          reference: entry.reference,
          kind: KIND_WORD[entry.type],
          to: pageOf[entry.type](entry.id),
        })),
    },
    page,
    ...(typed ? foundGroups(query, shown.found, shown.names) : []),
    { label: 'Recently active', rows: result.issues.map((one) => issue(one.number, one.title, one.kind)) },
    {
      label: 'Collections',
      rows: result.collections.map((collection) => ({
        id: collection.id,
        title: titleFor(collection.title, '', query),
        icon: FoldersIcon,
        reference: collection.repo,
        kind: 'Collection',
        to: pageOf.collection(collection.id),
      })),
    },
  ]
}

export function ConsolePalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate()
  const router = useRouter()
  const queryClient = useQueryClient()
  // nothing is read for a closed palette: a page that shows none of it loads none of it
  const cards = useOpenIssueCards(open)
  const collections = useQuery({ ...collectionListQuery, enabled: open })
  const needs = useNeeds().data
  const location = useRouterState({ select: (s) => s.location })
  const [typedQuery] = useState(createTypedQuery)
  const typed = useSyncExternalStore(typedQuery.subscribe, typedQuery.get)
  const library = useLibrary('', open).data
  const find = useFind(open ? typed : '')
  const products = useThreads().data?.on
  const names = useMemo(() => new Map((products ?? []).map((one) => [one.product, one.name])), [products])
  const found = useMemo(
    (): Found => ({ view: find.data, away: find.isError || find.failureCount > 0 }),
    [find.data, find.isError, find.failureCount],
  )
  const [recent, setRecent] = useState(readRecent)
  // Read again at every opening: the visits since the last one are in storage.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setRecent(readRecent())
  }

  const view = useMemo(() => viewOf(location.pathname, location.search), [location.pathname, location.search])
  // the acts of the thing in view lead: the change in the panel, else the page's own change, chat or product
  const peek = peekOf(location.search)
  const thing = !open
    ? null
    : peek?.kind === 'issue'
      ? ({ kind: 'change', number: Number(peek.id) } as const)
      : thingAt(location.pathname)
  const things = useThingActs(thing)
  const { run } = useActs()
  const inView = useIssue(view?.type === 'issue' ? view.id : '', open && view?.type === 'issue').data
  const viewFacts = useMemo(() => {
    const facts = { origin: window.location.origin } as ViewFacts
    if (view?.type === 'issue') {
      facts.repo = inView?.repoName ?? null
      facts.needItem = needs?.items.find((item) => item.issue === `issue_${view.id}`)?.id ?? null
    }
    if (view?.type === 'collection') {
      const collection = collections.data?.collections.find((one) => one.id === view.id)
      facts.pinned = collection ? collection.pinnedAt !== null : null
    }
    return facts
  }, [view, inView, needs, collections.data])
  const context = useMemo(() => contextActions(view, viewFacts), [view, viewFacts])
  const again = useMemo(() => openAgain(library, view), [library, view])

  const copy = (text: string) => () => {
    navigator.clipboard.writeText(text).catch((error: unknown) => console.warn('Copy failed', error))
  }
  const contextRun = (id: string, entry: { copy?: string | undefined }): (() => void) => {
    if (entry.copy !== undefined) return copy(entry.copy)
    if (id === 'context-pin' && view?.type === 'collection') {
      const pinned = viewFacts.pinned === true
      return () =>
        void pinCollection(view.id, !pinned)
          .then(() => queryClient.invalidateQueries({ queryKey: ['artifact-collections'] }))
          .catch((error: unknown) => console.warn('Pin failed', error))
    }
    if (id === 'context-answer' && viewFacts.needItem) {
      const item = viewFacts.needItem
      return () => void navigate({ to: '/needs-you', ...needsFilters.field.item.link(item) })
    }
    if (id === 'context-chain') {
      const project = view?.type === 'project' ? view.name : viewFacts.repo
      if (project) return () => void navigate({ to: '/work', search: { project } as never })
    }
    return () => undefined
  }

  const source = {
    issues: (cards.data?.issues ?? []).map((card): IssueEntry => ({
      number: card.id,
      title: card.title,
      repo: card.repoName,
      kind: card.kind,
      state: card.state,
      updatedAt: card.updatedAt,
    })),
    documents: [...(library?.again ?? []), ...(library?.current.flatMap((group) => group.documents) ?? [])].map(
      ({ id, title }) => ({ id, title }),
    ),
    collections: (collections.data?.collections ?? []).map((collection): CollectionEntry => ({
      id: collection.id,
      title: collection.title,
      repo: collection.repo,
    })),
    context,
  }
  // a visit the lists at hand do not name is asked for by its number or id
  const known = new Set([...source.issues.map((one) => String(one.number)), ...source.documents.map((one) => one.id)])
  const unnamed =
    open && cards.data && library
      ? recent.flatMap((entry) =>
          (entry.type === 'issue' || entry.type === 'artifact') && !known.has(entry.id) ? [entry.id] : [],
        )
      : []
  const asked = useFindRefs(unnamed)
  const recentTitles = new Map(asked.map((hit) => [hit.ref, hit]))
  const commands = useMemo(
    () => consoleCommands({ router, queryClient, openPalette: () => onOpenChange(true) }),
    [router, queryClient, onOpenChange],
  )

  const rank = useMemo(() => commandRank(commands), [commands])

  const pageRow = (entry: PaletteResult['context'][number]): PaletteRow => ({
    id: entry.id,
    title: entry.title,
    icon: entry.id === 'context-pin' ? PushPinIcon : CopyIcon,
    kind: 'Action',
    run: contextRun(entry.id, entry),
  })

  return (
    <CommandPalette
      commands={commands}
      rank={rank}
      open={open}
      onOpenChange={onOpenChange}
      placeholder="Find a chat, a change, a document or a command"
      mark
      {...(thing && things.acts
        ? {
            actions: {
              label: things.name ?? 'This page',
              actions: asActions(things.acts, (act) => run(act, thing)),
            },
          }
        : {})}
      preview={(row, query) => (
        <PalettePreview
          row={row}
          query={query}
          facts={previewFacts(row.id, {
            hits: found.view?.results ?? [],
            names,
            library,
            issues: source.issues,
          })}
        />
      )}
      groups={(query) => {
        typedQuery.note(query)
        const result = searchPalette(query, source, recent)
        // With a thing in view its acts are all Find shows at rest (basalt-ui draws an app's groups above them);
        // the recent things come back with the first letter and on every other page.
        if (query.trim() === '' && thing && things.acts) return []
        const leading = drawable(commands, query.trim(), new Set(result.places.map((place) => place.to))).map(
          ({ command, label }): PaletteRow => ({
            id: command.id,
            title: label,
            ...(command.icon === undefined ? {} : { icon: command.icon }),
            kind: 'Command',
            run: () => void command.run(),
          }),
        )
        return groupsOf(query.trim(), result, pageRow, { again, found, names, recentTitles }, leading)
      }}
    />
  )
}
