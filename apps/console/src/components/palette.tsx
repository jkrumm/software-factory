import {
  ArrowRightIcon,
  ChatsIcon,
  ChartBarIcon,
  CopyIcon,
  FileTextIcon,
  FolderIcon,
  FoldersIcon,
  GaugeIcon,
  GitCommitIcon,
  GraphIcon,
  HashIcon,
  HouseIcon,
  KeyboardIcon,
  LightningIcon,
  ListChecksIcon,
  MapPinIcon,
  MoonIcon,
  PencilSimpleIcon,
  PlusIcon,
  PushPinIcon,
  RobotIcon,
  SunIcon,
  WarningIcon,
  XSquareIcon,
} from '@phosphor-icons/react'
import { planPage } from '@/lib/plan-page'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { linkOptions, useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
import type { NavTarget } from 'basalt-ui'
import { navTarget } from 'basalt-ui/router'
import { CommandPalette, type PaletteGroup, type PaletteRow } from 'basalt-ui/shell'
import { defaultRank } from 'basalt-ui/ui/combobox'
import { type ComponentProps, useMemo, useState, useSyncExternalStore } from 'react'
import type { FindHit, FindKind, FindView } from '@software-factory/contract'
import { asActions } from '@/components/acts/as-actions'
import { useActs } from '@/components/acts/context'
import { useThingActs } from '@/components/acts/use-thing-acts'
import { consoleCommands } from '@/lib/commands'
import { openPeek, peekOf, setPeekList } from '@/lib/peek'
import { thingAt } from '@/lib/thing'
import { pinCollection } from '@/lib/api'
import { useTouch } from '@/lib/coarse'
import { againRows, goRows, type AgainRow, type GoRow, type VisitNames } from '@/lib/find-rows'
import { currentTheme, setThemePreference } from '@/lib/theme'
import {
  type CollectionEntry,
  contextActions,
  placesFor,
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
import { useNeeds } from '@/queries/needs'
import { useGoFigures } from '@/queries/now'
import { pageLink } from '@/components/yours/link'
import { useYours } from '@/queries/yours'
import { readRecent, type RecentEntry, type RecentType } from '@/lib/recent'
import { libraryFilters } from '@/lib/filters'
import { format } from '@/lib/format'
import { plainDays } from '@/lib/library'
import { createTypedQuery } from '@/lib/typed-query'
import { SEARCH_MIN } from '@/queries/library'
import { useThreads } from '@/queries/threads'
import { ISSUE_OUTCOMES, STATE_LABELS } from '@software-factory/contract'
import { SHIPPED_SIGN } from '@/components/work/marks'

/** The page of a thing the palette lists; the shell records the visit as the address changes. */
const pageOf: Record<RecentType, (id: string) => NavTarget> = {
  issue: (id) => navTarget(linkOptions({ to: '/issues/$id', params: { id } })),
  artifact: (id) => navTarget(linkOptions({ to: '/artifacts/$id', params: { id } })),
  collection: (id) => navTarget(linkOptions({ to: '/artifacts/collections/$id', params: { id } })),
  project: (id) => navTarget(linkOptions({ to: '/projects/$name', params: { name: id } })),
  product: (id) => navTarget(linkOptions({ to: '/products/$name', params: { name: id } })),
  chat: (id) => navTarget(linkOptions({ to: '/chats/$id', params: { id } })),
}

const AGAIN_ICON: Record<RecentType, PaletteRow['icon']> = {
  issue: GitCommitIcon,
  artifact: FileTextIcon,
  collection: FoldersIcon,
  project: ListChecksIcon,
  product: FolderIcon,
  chat: ChatsIcon,
}

const GO_ICON: Partial<Record<GoRow['to'], PaletteRow['icon']>> = {
  '/': HouseIcon,
  '/yours': LightningIcon,
  '/work': GraphIcon,
  '/results': ChartBarIcon,
  '/limits': GaugeIcon,
  '/documents': FileTextIcon,
  '/chats': ChatsIcon,
}

/** A change opens in the panel over the page he is on, as a row opens it; Find's own page closes to the Overview first. */
type OpenChange = (id: string) => () => void

const againRow = (row: AgainRow, openChange: OpenChange): PaletteRow => ({
  id: `${row.type}-${row.id}`,
  title: row.title,
  icon: AGAIN_ICON[row.type],
  detail: row.note,
  reference: row.state ?? format.relative(new Date(row.at)),
  ...(row.type === 'issue' ? { run: openChange(row.id) } : { to: pageOf[row.type](row.id) }),
})

const goRow = (row: GoRow, touch: boolean): PaletteRow => ({
  id: `go-${row.to}`,
  title: row.name,
  icon: GO_ICON[row.to] ?? MapPinIcon,
  ...(row.figure === null ? {} : { detail: row.figure }),
  // keys are no hint to a finger
  ...(touch || row.keys === '' ? {} : { reference: row.keys }),
  to: navTarget(linkOptions({ to: row.to })),
})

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
 * The commands below the app's own groups: none before a word is typed (the places and "Do" stand there), only the acts
 * a page holds; with words, without the built-in group of the places, which repeats the "Go to" commands with the
 * Console's own keys, and without the ones drawn above.
 */
const commandRank =
  (commands: Commands): NonNullable<ComponentProps<typeof CommandPalette>['rank']> =>
  (query, items) => {
    const words = query.trim()
    // the rank is asked of every row, a thing's acts too: at rest they are all that is left
    if (words === '') return items.filter((item) => (item as { bound?: boolean }).bound === true)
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

/** Where a found thing opens: a chat at its message or notes, a document at the word, a plan on its page. */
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
  if (hit.kind === 'product') return navTarget(linkOptions({ to: '/products/$name', params: { name: hit.ref } }))
  if (hit.kind === 'plan') return navTarget(linkOptions(planPage(hit.ref)))
  if (hit.kind === 'document')
    return documentAt(hit.ref, hit.quote ?? (hit.where === 'text' ? wordIn(hit.passage, query) : undefined))
  return navTarget(linkOptions({ to: '/agents/$id', params: { id: hit.ref } }))
}

/** An ended change wears its sign, as on the Ended page: its `state` is then `shipped` or how it was dropped. */
const foundSign = (hit: FindHit) => {
  if (hit.kind !== 'change') return KIND_FOUND[hit.kind]
  if (hit.state === 'shipped') return SHIPPED_SIGN
  return ISSUE_OUTCOMES.some((outcome) => outcome === hit.state) ? XSquareIcon : KIND_FOUND.change
}

function foundRow(hit: FindHit, query: string, names: ReadonlyMap<string, string>, openChange: OpenChange): PaletteRow {
  const passage = hit.passage === '' ? '' : plainDays(fromWord(hit.passage, query))
  const product = names.get(hit.product ?? '') ?? hit.product ?? ''
  const when = hit.at === null ? null : format.date(new Date(hit.at), 'day')
  const facts = [passage, hit.kind === 'document' ? null : hit.state, when].filter(Boolean).join(' · ')
  return {
    id: findRowId(hit),
    title: titleFor(hit.title, passage, query),
    icon: foundSign(hit),
    // the column beside the title is narrow: the product alone there, or the change's number
    reference: hit.kind === 'change' ? `#${hit.ref}` : hit.kind === 'product' ? hit.state : product,
    ...(facts === '' || hit.kind === 'product' ? {} : { detail: facts }),
    ...(hit.kind === 'change' ? { run: openChange(hit.ref) } : { to: foundTo(hit, query) }),
  }
}

/** What the server answered for the typed words; `away` when it did not, `view` then possibly the last words'. */
interface Found {
  view: FindView | undefined
  away: boolean
}

/** The found things in the server's order, a group a kind, and the way to all documents. */
function foundGroups(
  query: string,
  found: Found,
  names: ReadonlyMap<string, string>,
  openChange: OpenChange,
): PaletteGroup[] {
  if (!askable(query)) return []
  const hits = found.view?.results ?? []
  const unread = found.away ? ['find'] : (found.view?.unread ?? [])
  const groups = [...new Set(hits.map((hit) => hit.kind))].map((kind) => ({
    label: KIND_GROUP[kind],
    rows: hits.filter((hit) => hit.kind === kind).map((hit) => foundRow(hit, query, names, openChange)),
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
    to: navTarget(linkOptions({ to: '/documents', search: libraryFilters.field.q.link(query).search, replace: true })),
  }
  return [
    { label: 'Not read', rows: away },
    ...groups,
    { label: 'Documents by text', rows: query.length >= SEARCH_MIN ? [all] : [] },
  ]
}

/** What stands in Find before a word is typed: this page's own, what he opened last, the places and what to do. */
function restGroups(shown: {
  page: PaletteGroup
  again: readonly AgainRow[]
  go: readonly GoRow[]
  act: readonly PaletteRow[]
  touch: boolean
  openChange: OpenChange
}): PaletteGroup[] {
  const again: PaletteGroup = { label: 'Open again', rows: shown.again.map((row) => againRow(row, shown.openChange)) }
  const go: PaletteGroup = { label: 'Go to', rows: shown.go.map((row) => goRow(row, shown.touch)) }
  // a finger has no keys to reach a place by: the places stand first there
  return [shown.page, ...(shown.touch ? [go, again] : [again, go]), { label: 'Do', rows: shown.act }]
}

/** The typed words' groups, in the order drawn: Enter takes the first row of the first one. */
function typedGroups(
  query: string,
  result: PaletteResult,
  pageRow: (entry: PaletteResult['context'][number]) => PaletteRow,
  shown: { found: Found; names: ReadonlyMap<string, string>; openChange: OpenChange },
  commands: readonly PaletteRow[],
): PaletteGroup[] {
  const openNumber = result.openNumber
  const found = shown.found.view?.results.some((hit) => hit.kind === 'change' && hit.ref === String(openNumber))
  return [
    {
      label: 'Open change',
      rows:
        openNumber === null || found
          ? []
          : [
              {
                id: String(openNumber),
                title: `Open change #${openNumber}`,
                icon: HashIcon,
                reference: `#${openNumber}`,
                kind: 'Change',
                run: shown.openChange(String(openNumber)),
              },
            ],
    },
    {
      label: 'Go to',
      rows: result.places.map((place) => ({
        id: `place-${place.to}`,
        title: place.name,
        icon: MapPinIcon,
        kind: 'Place',
        to: navTarget(linkOptions({ to: place.to })),
      })),
    },
    { label: 'Commands', rows: [...commands] },
    { label: 'This page', rows: result.context.map(pageRow) },
    ...foundGroups(query, shown.found, shown.names, shown.openChange),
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

/** The names of the things he visited: the server is asked for the changes and documents among them. */
function useVisitNames(
  recent: readonly RecentEntry[],
  open: boolean,
  products: ReadonlyMap<string, string>,
  collections: readonly CollectionEntry[],
): VisitNames {
  const chats = useThreads().data?.threads
  const refs = open
    ? recent.flatMap((entry) => (entry.type === 'issue' || entry.type === 'artifact' ? [entry.id] : []))
    : []
  const asked = useFindRefs(refs)
  const named = (kind: FindKind) => new Map(asked.filter((hit) => hit.kind === kind).map((hit) => [hit.ref, hit]))
  return {
    changes: named('change'),
    documents: named('document'),
    chats: new Map(
      (chats ?? []).map((chat) => [
        String(chat.thread),
        { title: chat.title, product: chat.product, asks: chat.state === 'asks' },
      ]),
    ),
    collections: new Map(collections.map((one) => [one.id, one.title])),
    products,
  }
}

export function ConsolePalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate()
  const router = useRouter()
  const queryClient = useQueryClient()
  // nothing is read for a closed palette: a page that shows none of it loads none of it
  const collections = useQuery({ ...collectionListQuery, enabled: open })
  const needs = useNeeds().data
  const location = useRouterState({ select: (s) => s.location })
  const [typedQuery] = useState(createTypedQuery)
  const typed = useSyncExternalStore(typedQuery.subscribe, typedQuery.get)
  const find = useFind(open ? typed : '')
  const threads = useThreads().data
  const products = threads?.on
  const names = useMemo(
    () =>
      new Map(
        // by the product's key, which is what a visit to its page records
        (products ?? []).map((one) => [one.product, one.name] as const),
      ),
    [products],
  )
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
  // the acts of the thing in view lead: the change in the panel, else the page's own change, chat, product or document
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
  const touch = useTouch()
  const figures = useGoFigures(open)
  const head = useYours().data?.head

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
      return () => void navigate(pageLink(item))
    }
    if (id === 'context-chain') {
      const project = view?.type === 'project' ? view.name : viewFacts.repo
      if (project) return () => void navigate({ to: '/work', search: { project } as never })
    }
    return () => undefined
  }

  const listed = (collections.data?.collections ?? []).map((collection): CollectionEntry => ({
    id: collection.id,
    title: collection.title,
    repo: collection.repo,
  }))
  const source = { collections: listed, context }
  const visits = useVisitNames(recent, open, names, listed)
  // the thing he looks at is not one to open again
  const inSight =
    thing === null
      ? view
      : thing.kind === 'change'
        ? { type: 'issue' as const, id: String(thing.number) }
        : thing.kind === 'chat'
          ? { type: 'chat' as const, id: String(thing.thread) }
          : thing.kind === 'document'
            ? { type: 'artifact' as const, id: thing.id }
            : thing.kind === 'product'
              ? { type: 'product' as const, id: thing.slug }
              : // a plan is none of what Find keeps as opened
                view
  const again = againRows(recent, visits, inSight)
  const go = goRows({
    ...figures,
    yours: head ? { count: head.count, minutes: head.minutes } : null,
    // the list holds every open chat, the ones the rail does not show too (`rest` counts those again)
    chats: threads ? threads.threads.filter((chat) => chat.state !== 'ended').length : null,
  })
  const commands = useMemo(
    () => consoleCommands({ router, queryClient, openPalette: () => onOpenChange(true) }),
    [router, queryClient, onOpenChange],
  )

  const rank = useMemo(() => commandRank(commands), [commands])

  const openChange: OpenChange = (id) => () => {
    const open = () => {
      // Find names no list to step through
      setPeekList([])
      openPeek({ kind: 'issue', id }, document.body)
    }
    if (router.state.location.pathname !== '/find') open()
    else void router.navigate({ to: '/', replace: true }).then(open)
  }

  const dark = currentTheme() === 'dark'
  const act: PaletteRow[] = [
    ...(['chat.new', 'chat.change'] as const).flatMap((id) => {
      const command = commands.commands[id]
      if (typeof command.label !== 'string') return []
      return [
        {
          id: `do-${id}`,
          title: command.label,
          icon: id === 'chat.new' ? PlusIcon : PencilSimpleIcon,
          ...(touch || command.chord === undefined ? {} : { reference: command.chord.toUpperCase() }),
          run: () => void command.run(),
        } satisfies PaletteRow,
      ]
    }),
    {
      id: 'do-theme',
      title: dark ? 'Light' : 'Dark',
      icon: dark ? SunIcon : MoonIcon,
      run: () => setThemePreference(dark ? 'light' : 'dark'),
    },
  ]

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
      placeholder="Find, or say what to do"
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
          facts={previewFacts(row.id, { hits: found.view?.results ?? [], names })}
        />
      )}
      groups={(query) => {
        typedQuery.note(query)
        const words = query.trim()
        const result = searchPalette(query, source)
        if (words === '') {
          // the acts of a thing in view stand above (basalt-ui draws them first), so its copy rows are not repeated
          const rows = thing && things.acts ? [] : result.context.map(pageRow)
          return restGroups({ page: { label: 'This page', rows }, again, go, act, touch, openChange })
        }
        const leading = drawable(commands, words, new Set(result.places.map((place) => place.to))).map(
          ({ command, label }): PaletteRow => ({
            id: command.id,
            title: label,
            ...(command.icon === undefined ? {} : { icon: command.icon }),
            ...(touch || command.chord === undefined ? {} : { reference: command.chord.toUpperCase() }),
            kind: 'Command',
            run: () => void command.run(),
          }),
        )
        return typedGroups(words, result, pageRow, { found, names, openChange }, leading)
      }}
    />
  )
}
