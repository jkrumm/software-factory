import {
  ClockCounterClockwiseIcon,
  CopyIcon,
  FilesIcon,
  FolderIcon,
  ArrowRightIcon,
  ChatCircleIcon,
  ChatsIcon,
  FileTextIcon,
  FoldersIcon,
  HashIcon,
  KeyboardIcon,
  PushPinIcon,
} from '@phosphor-icons/react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { linkOptions, useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
import type { NavTarget } from 'basalt-ui'
import { navTarget } from 'basalt-ui/router'
import { CommandPalette, type PaletteGroup, type PaletteRow } from 'basalt-ui/shell'
import { defaultRank } from 'basalt-ui/ui/combobox'
import { type ComponentProps, useMemo, useState, useSyncExternalStore } from 'react'
import type { IssueKind, ThreadFindView } from '@software-factory/contract'
import { KIND_ICON } from '@/components/kit/kind-badge'
import { consoleCommands } from '@/lib/commands'
import { projectsOf } from '@/lib/flow'
import { pinCollection } from '@/lib/api'
import {
  type ArtifactEntry,
  type CollectionEntry,
  commentRows,
  contextActions,
  documentRows,
  numberOf,
  openAgain,
  type OpenedDocument,
  type SearchHit,
  type IssueEntry,
  type PaletteResult,
  type ProjectEntry,
  searchPalette,
  fromWord,
  textScore,
  titleFor,
  type ViewFacts,
  viewOf,
} from '@/lib/palette'
import { previewFacts } from '@/lib/palette-preview'
import { PalettePreview } from '@/components/palette-preview'
import { collectionListQuery, useIssueCards, usePaletteArtifacts } from '@/queries/palette'
import { useFlow } from '@/queries/work'
import { useNeeds } from '@/queries/needs'
import { readRecent, type RecentType } from '@/lib/recent'
import { libraryFilters, needsFilters } from '@/lib/filters'
import { format } from '@/lib/format'
import { plainDays, plainSentence } from '@/lib/library'
import { createTypedQuery } from '@/lib/typed-query'
import { SEARCH_MIN, useDocumentSearch, useLibrary } from '@/queries/library'
import { useThreadFind, useThreads } from '@/queries/threads'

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

/** A command whose name holds the words leads the documents: `groups` draws it, above what the text search finds. */
const leadsDocuments = (label: string, query: string): boolean =>
  query.length >= SEARCH_MIN && textScore(label, query) >= 200

type Commands = ReturnType<typeof consoleCommands>

/** The commands `groups` may draw itself: listed, usable now and of no one area. The same list is taken off below. */
const drawable = (commands: Commands, query: string) =>
  commands.entries.flatMap((command) =>
    command.listed !== false &&
    command.area === undefined &&
    command.enabled?.() !== false &&
    typeof command.label === 'string' &&
    leadsDocuments(command.label, query)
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
    const above = new Set(drawable(commands, query.trim()).map(({ command }) => command.id))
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

/** A hit in a message opens the chat at it, one in the notes opens them. */
const chatAt = (hit: ThreadFindView['results'][number]): NavTarget =>
  navTarget(
    linkOptions({
      to: '/chats/$id',
      params: { id: String(hit.thread) },
      search: hit.where === 'notes' ? { tab: 'notes' as const } : hit.n === null ? {} : { at: String(hit.n) },
    }),
  )

/** A chat row names its product by the word he gave it, what was said, the day of the hit and whether it ended. */
function chatGroup(found: ChatsFound, query: string): PaletteGroup {
  if (found.away)
    return {
      label: 'Chats',
      rows: [
        {
          id: 'chats-away',
          title: 'The chat search does not answer',
          icon: ChatsIcon,
          to: navTarget(linkOptions({ to: '/chats' })),
        },
      ],
    }
  return {
    label: 'Chats',
    rows: found.hits.map((hit) => {
      const passage = fromWord(hit.passage, query)
      return {
        id: `chat-${hit.thread}`,
        title: titleFor(hit.title, passage, query),
        icon: ChatsIcon,
        // the column beside the title is narrow: the product alone there, what was said leads the second line
        reference: found.names.get(hit.product ?? '') ?? hit.product ?? '',
        detail: [passage, format.date(new Date(hit.at), 'day'), hit.ended ? 'ended' : null].filter(Boolean).join(' · '),
        to: chatAt(hit),
      }
    }),
  }
}

interface ChatsFound {
  hits: ThreadFindView['results']
  away: boolean
  names: ReadonlyMap<string, string>
}

/** What the text search answered for the typed words; `away` when it did not, `hits` then empty. */
interface Searched {
  hits: readonly SearchHit[]
  away: boolean
}

/** The documents and his comments for a query long enough to search their text, with the way to all results. */
function textGroups(
  query: string,
  result: PaletteResult,
  artifacts: readonly ArtifactEntry[],
  searched: Searched,
  chats: ChatsFound,
): PaletteGroup[] {
  const documents: PaletteRow[] = searched.away
    ? result.artifacts.map((artifact) => ({
        id: artifact.id,
        title: artifact.title,
        icon: FileTextIcon,
        to: pageOf.artifact(artifact.id),
      }))
    : documentRows(query, artifacts, searched.hits).map((row) => ({
        id: row.id,
        title: titleFor(row.title, row.passage, query),
        icon: FileTextIcon,
        reference: row.product,
        ...(row.passage === '' ? {} : { detail: plainDays(row.passage) }),
        to: documentAt(row.id, row.at),
      }))
  const all: PaletteRow = {
    id: 'all-results',
    title: 'All results',
    icon: ArrowRightIcon,
    to: navTarget(linkOptions({ to: '/library', ...libraryFilters.field.q.link(query) })),
  }
  const comments = commentRows(query, searched.hits)
  // with nothing found there is no list to see all of; while the search is away it is the way on
  const more = documents.length > 0 || comments.length > 0 || searched.away
  return [
    chatGroup(chats, query),
    {
      label: searched.away ? 'Titles only: the text search does not answer' : 'Documents',
      rows: more ? [...documents, all] : [],
    },
    {
      label: 'Your comments',
      rows: comments.map((row) => ({
        id: row.id,
        title: `You, ${format.date(new Date(row.madeAt), 'day', { month: 'long' })}: ${row.comment}`,
        icon: ChatCircleIcon,
        detail: fromWord(row.documentTitle, query),
        to: documentAt(row.document, row.at),
      })),
    },
  ]
}

/** The found things as the palette's groups, in the order drawn: Enter takes the first row of the first one. */
function groupsOf(
  query: string,
  result: PaletteResult,
  pageRow: (entry: PaletteResult['context'][number]) => PaletteRow,
  documents: {
    again: readonly OpenedDocument[]
    artifacts: readonly ArtifactEntry[]
    searched: Searched
    chats: ChatsFound
  },
  commands: readonly PaletteRow[],
): PaletteGroup[] {
  const issue = (number: number, title: string, kind: string | null): PaletteRow => ({
    id: String(number),
    title: titleFor(title, '', query),
    icon: KIND_ICON[kind as IssueKind] ?? HashIcon,
    reference: `#${number}`,
    kind: 'Issue',
    to: pageOf.issue(String(number)),
  })
  const projects: PaletteGroup = {
    label: 'Projects',
    rows: result.projects.map((project) => ({
      id: project.name,
      title: project.name,
      icon: FolderIcon,
      reference: `${project.open} open`,
      kind: 'Project',
      to: pageOf.project(project.name),
    })),
  }
  const page: PaletteGroup = { label: 'This page', rows: result.context.map(pageRow) }
  // on an empty query the actions on this page lead; on a typed one the things that match do, and the actions follow them
  const typed = query !== ''
  const searchable = query.length >= SEARCH_MIN
  const text = searchable ? textGroups(query, result, documents.artifacts, documents.searched, documents.chats) : []
  // a bare number names an Issue and a project's whole name the project: the documents follow them
  const textFirst = numberOf(query) === null && !result.projectFirst
  const opened = new Set(documents.again.map((document) => document.id))
  return [
    {
      label: 'Open Issue',
      rows: result.openNumber === null ? [] : [issue(result.openNumber, `Open Issue #${result.openNumber}`, null)],
    },
    { label: 'Open again', rows: typed ? [] : documents.again.map(openedRow) },
    {
      label: 'Recent',
      rows: result.recent
        .filter((entry) => entry.type !== 'artifact' || !opened.has(entry.id))
        .map((entry) => ({
          id: `${entry.type}-${entry.id}`,
          title: entry.title,
          icon: ClockCounterClockwiseIcon,
          reference: entry.reference,
          kind: KIND_WORD[entry.type],
          to: pageOf[entry.type](entry.id),
        })),
    },
    ...(typed ? [] : [page]),
    ...(result.projectFirst ? [projects] : []),
    { label: 'Commands', rows: [...commands] },
    ...(textFirst ? text : []),
    {
      label: typed ? 'Issues' : 'Recently active',
      rows: result.issues.map((found) => issue(found.number, found.title, found.kind)),
    },
    ...(result.projectFirst ? [] : [projects]),
    ...(textFirst ? [] : text),
    // words too short to search the text for: the titles alone
    {
      label: 'Artifacts',
      rows: searchable
        ? []
        : result.artifacts.map((artifact) => ({
            id: artifact.id,
            title: titleFor(artifact.title, '', query),
            icon: FilesIcon,
            reference: artifact.id,
            kind: 'Artifact',
            to: pageOf.artifact(artifact.id),
          })),
    },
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
    ...(typed ? [page] : []),
  ]
}

export function ConsolePalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const navigate = useNavigate()
  const router = useRouter()
  const queryClient = useQueryClient()
  // The lists are watched only while the palette is open: the page's idle prefetch (`prefetchPalette`) filled the cache, an
  // opening shows it at once and refreshes it, and the stream never refetches 550 KB behind a closed palette.
  const cards = useIssueCards(open)
  const artifacts = usePaletteArtifacts(open)
  const collections = useQuery({ ...collectionListQuery, enabled: open })
  const flow = useFlow(open).data
  const needs = useNeeds().data
  const location = useRouterState({ select: (s) => s.location })
  const [typedQuery] = useState(createTypedQuery)
  const typed = useSyncExternalStore(typedQuery.subscribe, typedQuery.get)
  const library = useLibrary('', open).data
  const search = useDocumentSearch(open ? typed : '')
  const searched = useMemo(
    (): Searched => ({
      hits: search.data?.results ?? [],
      away: search.isError || search.failureCount > 0,
    }),
    [search.data, search.isError, search.failureCount],
  )
  const chatSearch = useThreadFind(open ? typed : '')
  const products = useThreads().data?.on
  const chats = useMemo(
    (): ChatsFound => ({
      hits: chatSearch.data?.results ?? [],
      away: chatSearch.isError || chatSearch.failureCount > 0,
      names: new Map((products ?? []).map((one) => [one.product, one.name])),
    }),
    [chatSearch.data, chatSearch.isError, chatSearch.failureCount, products],
  )
  const [recent, setRecent] = useState(readRecent)
  // Read again at every opening: the visits since the last one are in storage.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setRecent(readRecent())
  }

  const view = useMemo(() => viewOf(location.pathname, location.search), [location.pathname, location.search])
  const viewFacts = useMemo(() => {
    const facts = { origin: window.location.origin } as ViewFacts
    if (view?.type === 'issue') {
      facts.repo = cards.data?.issues.find((card) => String(card.id) === view.id)?.repoName ?? null
      facts.needItem = needs?.items.find((item) => item.issue === `issue_${view.id}`)?.id ?? null
    }
    if (view?.type === 'collection') {
      const found = collections.data?.collections.find((collection) => collection.id === view.id)
      facts.pinned = found ? found.pinnedAt !== null : null
    }
    return facts
  }, [view, cards.data, needs, collections.data])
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

  const source = useMemo(
    () => ({
      issues: (cards.data?.issues ?? []).map((card): IssueEntry => ({
        number: card.id,
        title: card.title,
        repo: card.repoName,
        kind: card.kind,
        state: card.state,
        updatedAt: card.updatedAt,
      })),
      projects: (flow ? projectsOf(flow) : []).map((name): ProjectEntry => ({
        name,
        open: flow?.perProject.find((project) => project.repo === name)?.open ?? 0,
      })),
      artifacts: (artifacts.data?.artifacts ?? []).map((artifact): ArtifactEntry => ({
        id: artifact.id,
        title: artifact.title,
        kind: artifact.kind,
      })),
      collections: (collections.data?.collections ?? []).map((collection): CollectionEntry => ({
        id: collection.id,
        title: collection.title,
        repo: collection.repo,
      })),
      context,
    }),
    [cards.data, flow, artifacts.data, collections.data, context],
  )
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
      placeholder="Find a document, a word in it, an Issue or a command"
      mark
      preview={(row, query) => (
        <PalettePreview
          row={row}
          query={query}
          facts={previewFacts(row.id, {
            hits: searched.hits,
            chats: chats.hits,
            names: chats.names,
            library,
            issues: source.issues,
            projects: source.projects,
          })}
        />
      )}
      groups={(query) => {
        typedQuery.note(query)
        const leading = drawable(commands, query).map(({ command, label }): PaletteRow => ({
          id: command.id,
          title: label,
          ...(command.icon === undefined ? {} : { icon: command.icon }),
          kind: 'Command',
          run: () => void command.run(),
        }))
        return groupsOf(
          query,
          searchPalette(query, source, recent),
          pageRow,
          { again, artifacts: source.artifacts, searched, chats },
          leading,
        )
      }}
    />
  )
}
