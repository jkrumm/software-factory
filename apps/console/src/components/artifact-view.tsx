import type { ArtifactDetail } from '@software-factory/contract'
import { ArrowLeftIcon, ListBulletsIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { type Focus, MarginMarks, type MarkContext, MarkSheet, TopMarks } from '@/components/artifact-comments'
import { CollapseButton, PANE, PANES_KEY, Rail, ReadingSizeControl } from '@/components/artifact-panes'
import { Composer, VerdictControl } from '@/components/artifact-panel'
import { TocBar, TocColumn } from '@/components/artifact-toc'
import { ArtifactContent, type Selected } from '@/components/artifact-content'
import { Ago } from '@/components/issue/ago'
import { ProjectChip } from '@/components/issue/project-chip'
import { ChangeSteps, NewerVersion, Rewritten } from '@/components/library/change-steps'
import { AboutDocument, LiveLine } from '@/components/library/live-line'
import { format } from '@/lib/format'
import { Skeleton } from '@/components/kit/skeleton'
import { EmptyState } from '@/components/page'
import { Section } from 'basalt-ui/page'
import { PaneSkeleton } from '@/components/reading/pane-skeleton'
import { Badge } from 'basalt-ui/ui/badge'
import { Button } from 'basalt-ui/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from 'basalt-ui/ui/popover'
import { RichTooltip } from 'basalt-ui/ui/tooltip'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import {
  type PanelSize,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  useDefaultLayout,
  usePanelRef,
} from 'basalt-ui/ui/resizable'
import { GLOBAL_PATH, KIND_WORDS, pictureSources, type TocItem } from '@/lib/artifact'
import { hasPlace, isSeenAnswer, numberedAnchor, numberMarks } from '@/lib/doc-marks'
import { scrollParentOf } from '@/lib/toc'
import { createDrafts, type Drafts } from '@/lib/drafts'
import { changeMarks, usePlain } from '@/lib/document-changes'
import { useKeptPlace } from '@/lib/kept-place'
import { placeKey } from '@/lib/tabs'
import { useWidth } from '@/lib/width'
import { type ReadingSize, setReadingSize, useReadingSize } from '@/lib/reading'
import { useNow } from 'basalt-ui'
import { useScreen } from '@/lib/screen'
import { refreshOwnerReads } from '@/lib/needs'
import { issueNumber } from '@/lib/policy'
import { markArtifactRead, writesRefused } from '@/lib/api'
import { queryClient } from '@/queries/client'
import { rereadLookAt } from '@/queries/look-at'
import { AskAbout } from '@/components/talk/ask-about'
import { useArtifact, useArtifactChanges, useArtifactPlans, useArtifactView, useIssue } from '@/queries/detail'
import { ViewDocument } from '@/components/view/document'
import { highlightAnchors, imageComments, paintAnchorOf, type ReviewItem, reviewItems, useReview } from '@/lib/review'
import { cn } from 'basalt-ui/core/cn'

/** The Issue's project chip, and the artifact's repo chip only where the repo is another project. */
function IssueProject({ issueId, repo }: { issueId: string; repo: string | null }) {
  const number = issueNumber(issueId)
  const { data: issue } = useIssue(String(number ?? issueId))
  const project = issue?.repoName
  return (
    <>
      {project ? <ProjectChip name={project} /> : null}
      {repo && repo !== project ? <ProjectChip name={repo} /> : null}
    </>
  )
}

// py-1 gives the link a 24 px target
const LINK_CLASS =
  'inline-flex min-w-0 items-center gap-1 rounded-md py-1 font-mono outline-none transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 pointer-coarse:min-h-11'

/**
 * The header's first line: kind, project, who filed it, the revision shown and when the owner read it, then the way back
 * to the Issue that owns it and the Issues it concerns.
 */
function ArtifactMeta({
  detail,
  now,
  peek,
  back,
}: {
  detail: ArtifactDetail
  now: number
  peek?: boolean
  /** on the document's own page: the way to the chat it belongs to */
  back: boolean
}) {
  const { artifact } = detail
  const owner = artifact.issueId ? issueNumber(artifact.issueId) : null
  const linked = artifact.links.flatMap((ref) => {
    const number = issueNumber(ref)
    return number === null || number === owner ? [] : [number]
  })
  const issues = [...(owner === null ? [] : [owner]), ...linked]
  const written = artifact.revisions.find((revision) => revision.n === detail.revision)?.createdAt
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <Badge>{KIND_WORDS[artifact.kind]}</Badge>
      {back && detail.chat ? (
        <Link
          to="/chats/$id"
          params={{ id: String(detail.chat.thread) }}
          // oxlint-disable-next-line basalt/router-search -- the chat route's own fields, written from another page; no basalt-ui gap
          search={{ tab: 'docs', doc: artifact.id }}
          className="inline-flex min-w-0 items-center gap-1 rounded-md py-1 pointer-coarse:min-h-11 text-foreground underline underline-offset-2 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          In the chat<span className="font-semibold">{detail.chat.title}</span>
        </Link>
      ) : null}
      {artifact.issueId ? (
        <IssueProject issueId={artifact.issueId} repo={artifact.repo} />
      ) : artifact.repo ? (
        <ProjectChip name={artifact.repo} />
      ) : null}
      {artifact.author === 'lead' ? <span>by the lead</span> : null}
      {written ? <span>· written {format.date(Date.parse(written), 'day')}</span> : null}
      {artifact.revisions.length > 1 ? <span>· {artifact.revisions.length} versions</span> : null}
      <span>
        · {artifact.readAt ? 'read ' : 'not read yet'}
        {artifact.readAt ? <Ago iso={artifact.readAt} now={now} className="font-mono" /> : null}
      </span>
      {issues.map((number) => (
        <Link
          key={number}
          to="/issues/$id"
          params={{ id: String(number) }}
          data-peek={peek ? undefined : 'off'}
          className={LINK_CLASS}
        >
          {number === owner ? <ArrowLeftIcon aria-hidden="true" className="size-3 shrink-0" /> : null}
          Issue {number}
        </Link>
      ))}
    </div>
  )
}

/** The header's Aa menu: the reading size, kept per browser. Its trigger is the one word Aa. */
function ReadingMenu({ size }: { size: ReadingSize }) {
  return (
    <Popover>
      <RichTooltip title="Reading options">
        <PopoverTrigger
          render={<Button type="button" variant="ghost" size="sm" data-basalt-hit="" aria-label="Reading options" />}
        >
          <span aria-hidden="true" className="font-semibold">
            Aa
          </span>
        </PopoverTrigger>
      </RichTooltip>
      <PopoverContent aria-label="Reading options" align="end" className="w-80">
        <div className="flex items-center justify-between gap-3 text-sm">
          <span className="text-muted-foreground">Text size</span>
          <ReadingSizeControl size={size} onChange={setReadingSize} />
        </div>
      </PopoverContent>
    </Popover>
  )
}

/**
 * The artifact: header, document and comments. The page lays them out in the viewport (the document and the comments
 * scroll apart); in a `peek` they stack and the panel scrolls as one. A comparison is the page's alone.
 */
export interface ArtifactViewProps {
  id: string
  revision: number | undefined
  compare?: number
  onPick: (next: { revision?: number; compare?: number }) => void
  /** words to open the document at: scrolled to and painted until he clicks in it */
  at?: string | undefined
  /** he clicked: the address drops `at` */
  onAtRead?: () => void
  /** inside the peek panel; else the view is Reading's detail pane and its panes follow the pane's own width */
  peek?: boolean
  /** shown before the reader chose it (Reading's first item): no read mark */
  glance?: boolean
  /**
   * beside the talk of a chat: the address is the chat's, so revisions are picked through `onPick`, none is set beside
   * another, and no way leads back to that chat
   */
  beside?: boolean
}

/**
 * What he has in hand in a document beside a talk: the words still unsent and the revision he reads. Folding the talk
 * changes the container and draws the reader anew. The chat's list of documents lets go of it.
 */
const inHand = new Map<string, { drafts: Drafts; held?: number }>()
export const letGo = (): void => inHand.clear()

function takeUp(id: string, beside: boolean): { drafts: Drafts; held?: number } {
  const kept = (beside ? inHand.get(id) : undefined) ?? { drafts: createDrafts() }
  if (beside) inHand.set(id, kept)
  return kept
}

function keepRevision(id: string, held: number | undefined): void {
  const kept = inHand.get(id)
  if (kept && held !== undefined) kept.held = held
}

/** Keyed on the artifact: the writes still on their way (and the selection, the open comment) belong to one artifact only. */
export function ArtifactView(props: ArtifactViewProps) {
  return <ArtifactViewOf key={props.id} {...props} />
}

/**
 * The widths (px): from `PANE_PANED` of the reader the document scrolls on its own under its header, from `PANE_TOC`
 * Contents stands beside it, and from `PANE_MARGIN` of the document's own width the marks stand at its right.
 */
const PANE_PANED = 860
const PANE_TOC = 1100
const PANE_MARGIN = 900

const NO_PLACES: ReadonlyMap<string, number> = new Map()

/** Whether two sets of places are the same to the pixel. */
const samePlaces = (a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean =>
  a.size === b.size && [...a].every(([id, top]) => Math.abs((b.get(id) ?? Number.NaN) - top) < 1)

/**
 * The margin beside a frame: it scrolls with the frame's document, and on its own for a card pushed past the frame's end.
 */
function FrameMargin({ top, children }: { top: number; children: React.ReactNode }) {
  const inner = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const area = inner.current && scrollParentOf(inner.current)
    if (area) area.scrollTop = top
  }, [top])
  return (
    <div className="flex min-h-0 w-76 shrink-0 flex-col">
      <ScrollArea aria-label="Comments in the margin" className="max-h-full">
        <div ref={inner}>{children}</div>
      </ScrollArea>
    </div>
  )
}

function ArtifactViewOf({ id, revision, compare, onPick, at, onAtRead, peek, glance, beside }: ArtifactViewProps) {
  // read anew on every visit: the saved copy of the page says nothing of when he last looked
  const live = useArtifact(id, revision, true, true)
  // the page holds the revision it opened with: a newer one is offered in a line above, the text never changes by itself
  const [kept] = useState(() => takeUp(id, beside === true))
  const [held, setHeld] = useState(kept.held)
  useEffect(() => {
    if (beside) keepRevision(id, held)
  }, [id, beside, held])
  // a view is drawn from its latest revision alone, so it follows the newest
  const holds = !peek && !glance && revision === undefined && live.data?.artifact.format !== 'view'
  if (holds && held === undefined && live.data && live.isFetchedAfterMount) setHeld(live.data.revision)
  const holding = revision === undefined && held !== undefined
  const pinned = useArtifact(id, held, holding)
  const primary = holding && pinned.data ? pinned : live
  const planState = useArtifactPlans(id)
  const screen = useScreen(live)
  // opening an artifact is the owner's look at it (a peek and a pre-chosen item are a glance): the revision shown is marked seen, and the lists refresh
  const shown = peek || glance ? undefined : primary.data?.revision
  useEffect(() => {
    // a page with no way to write (opened on the server's host) is refused: it reads without the mark
    if (shown === undefined || writesRefused()) return
    void markArtifactRead(id, { revision: shown, opened: true })
      .then(() =>
        Promise.all([
          refreshOwnerReads(queryClient, 'artifact-list', 'artifact-collections', 'library'),
          rereadLookAt(),
        ]),
      )
      .catch(() => undefined)
  }, [id, shown])
  const other = useArtifact(id, compare, compare !== undefined)
  // a view is drawn from the factory's reads of its latest revision; an older revision, or one set beside another, shows its spec
  const latest = Math.max(0, ...(primary.data?.artifact.revisions.map((r) => r.n) ?? []))
  const drawn = primary.data?.artifact.format === 'view' && compare === undefined && primary.data.revision === latest
  const resolved = useArtifactView(id, drawn)
  const now = useNow(30_000)
  // words still being written (a general comment, an edit, a verdict note) outlive the pane switch below, which builds its panes anew
  const { drafts } = kept
  const [selected, setSelected] = useState<Selected | null>(null)
  const [cleared, setCleared] = useState(0)
  const [focus, setFocus] = useState<Focus | null>(null)
  const [frame, setFrame] = useState<HTMLDivElement | null>(null)
  const width = useWidth(frame)
  // the peek is a glance: only the reader's own pane keeps a place
  const place = peek || !primary.data ? null : placeKey(id, primary.data.revision)
  useKeptPlace(frame, place, at === undefined)
  // the passage of the address, painted like a comment in focus; a comment he opens takes its place
  const asked = useMemo(() => (at === undefined ? null : { quote: at, word: true, tick: 1, scroll: true }), [at])
  // a new passage takes the place of a comment that was open
  const [askedFor, setAskedFor] = useState(at)
  // once a comment was opened the passage is used up: closing the comment must not jump back to it
  const [used, setUsed] = useState(false)
  if (askedFor !== at) {
    setAskedFor(at)
    setUsed(false)
    if (at !== undefined) setFocus(null)
  } else if (focus !== null && !used) setUsed(true)
  // a new selection leaves the comment that was open
  const onSelect = useCallback((next: Selected) => {
    setSelected(next)
    setFocus(null)
  }, [])
  const review = useReview(id)
  const [toc, setToc] = useState<TocItem[]>([])
  const [section, setSection] = useState<string | null>(null)
  const [jump, setJump] = useState<{ id: string; tick: number } | null>(null)
  const paned = !peek && width >= PANE_PANED
  const tocSide = paned && width >= PANE_TOC
  // the document scrolls on its own only where the reader is wide enough
  const stacked = !paned
  const reading = useReadingSize()
  // the panes' sizes are kept per browser, in one layout for three panes and one for two
  const panelIds = tocSide ? ['document', 'contents'] : ['document']
  const layout = useDefaultLayout({
    id: `${PANES_KEY}-${panelIds.length}`,
    panelIds,
    storage: window.localStorage,
  })
  const contentsPane = usePanelRef()
  const [contentsFolded, setContentsFolded] = useState(false)
  const trackContents = (size: PanelSize) => setContentsFolded(size.inPixels <= PANE.rail + 1)
  // the document's own width decides where the marks stand
  const [documentColumn, setDocumentColumn] = useState<HTMLDivElement | null>(null)
  const documentWidth = useWidth(documentColumn)
  const margin = paned && compare === undefined && documentWidth >= PANE_MARGIN
  // null until the page has said where its marks are
  const [places, setPlaces] = useState<ReadonlyMap<string, number> | null>(null)
  const onPlaces = useCallback(
    (next: ReadonlyMap<string, number>) => setPlaces((was) => (was && samePlaces(was, next) ? was : next)),
    [],
  )
  // a drawn view paints no numbers and reports nothing: every mark on it stands as a card
  const shownPlaces = drawn ? NO_PLACES : places
  const [frameView, setFrameView] = useState({ top: 0, height: 0 })
  const [unfolded, setUnfolded] = useState(false)
  // when he last opened this page before this visit (a list's "mark read" is no look): an older answer is one he has
  // seen. Taken once, from the first read of this visit, before the visit's own mark reaches the answer.
  const [seenAt, setSeenAt] = useState<{ at: string | null } | null>(null)
  if (seenAt === null && primary.data && primary.isFetchedAfterMount) setSeenAt({ at: primary.data.artifact.openedAt })
  const onJump = useCallback((to: string) => setJump((was) => ({ id: to, tick: (was?.tick ?? 0) + 1 })), [])
  // a click on a card brings its passage into view in the document; below a narrow one's middle the card stands
  const block = margin ? 'center' : 'upper'
  const onFocus = useCallback(
    (item: ReviewItem) =>
      setFocus((was) => ({
        ...paintAnchorOf(item),
        id: item.id,
        tick: (was?.tick ?? 0) + 1,
        scroll: true,
        block,
        edit: false,
        ...(item.image ? { image: { spot: item.image.x !== null } } : {}),
      })),
    [block],
  )

  const detail = primary.data
  const newest = Math.max(0, ...(live.data?.artifact.revisions.map((r) => r.n) ?? []))
  const offered = holding && newest > held ? newest : undefined
  // marks stand on the newest revision as he opened it, never beside another one
  const marked =
    !peek && !glance && compare === undefined && revision === undefined && !drawn ? detail?.revision : undefined
  const changed = useArtifactChanges(id, held === undefined ? undefined : marked)
  const newer = useArtifactChanges(id, offered, held)
  const changes = changed.data && changed.data.to === marked ? changed.data : undefined
  const [plain, setPlain] = usePlain(id, marked)
  const [stepped, setStepped] = useState<{ at: number; tick: number; to: number } | null>(null)
  const stepAt = stepped && stepped.to === marked ? stepped.at : null
  const onStep = useCallback(
    (next: number) =>
      setStepped((was) => (marked === undefined ? null : { at: next, to: marked, tick: (was?.tick ?? 0) + 1 })),
    [marked],
  )
  const shownFormat = detail?.artifact.format
  const marksOfChange = useMemo(
    () => (changes && shownFormat && !plain ? changeMarks(changes, shownFormat) : undefined),
    [changes, shownFormat, plain],
  )
  const step = useMemo(() => {
    const change = stepAt === null ? undefined : changes?.changes[stepAt]
    return change && stepped ? { n: change.n, tick: stepped.tick } : null
  }, [changes, stepAt, stepped])
  const items = useMemo(() => (detail ? reviewItems(detail, review.pending) : []), [detail, review.pending])
  const numbers = useMemo(() => numberMarks(items), [items])
  const quotes = useMemo(() => {
    const painted = new Set(highlightAnchors(items).map((anchor) => anchor.id))
    return items.filter((item) => painted.has(item.id)).map((item) => numberedAnchor(item, numbers))
  }, [items, numbers])
  const images = useMemo(() => imageComments(items, numbers), [items, numbers])
  // the sources of the artifact's pictures by hash: what a picture comment's card shows as its thumbnail
  const sources = useMemo(
    () =>
      detail ? pictureSources(detail.content, detail.artifact.format, detail.pictures) : new Map<string, string>(),
    [detail],
  )
  // the margin gives way to the card from below: an edit left open in it comes along, or its words would be out of sight
  const [wasMargin, setWasMargin] = useState(margin)
  if (wasMargin !== margin) {
    setWasMargin(margin)
    const editing = margin ? undefined : items.find((i) => hasPlace(i) && drafts.get(`edit:${i.id}`) !== undefined)
    if (editing)
      setFocus((was) => ({
        ...paintAnchorOf(editing),
        id: editing.id,
        tick: (was?.tick ?? 0) + 1,
        edit: false,
        scroll: false,
      }))
  }
  // a click on a highlighted passage opens its comment: for the owner's own, in edit mode; the passage is already in view
  const onOpen = useCallback(
    (quote: string, id?: string) => {
      // as on the cards, only a stored comment takes the focus: a `pending:` id is gone once the server's is read back
      const stored = items.filter((i) => !i.id.startsWith('pending:'))
      // the card from below opens to be read: no box takes the focus and no keyboard comes up until Edit is pressed
      const opened = (item: ReviewItem) => ({
        edit: margin && item.author === 'owner',
        scroll: !margin,
        block: margin ? ('center' as const) : ('upper' as const),
      })
      // a number names its comment
      const numbered = id && quote === '' ? stored.find((i) => i.id === id && !i.image && hasPlace(i)) : undefined
      if (numbered) {
        setFocus((was) => ({
          ...paintAnchorOf(numbered),
          id: numbered.id,
          tick: (was?.tick ?? 0) + 1,
          ...opened(numbered),
        }))
        return
      }
      // a badge or a pin on a picture names its comment
      const picture = id ? stored.find((i) => i.id === id && i.image && i.anchored) : undefined
      if (picture?.image) {
        setFocus((was) => ({
          ...paintAnchorOf(picture),
          id: picture.id,
          tick: (was?.tick ?? 0) + 1,
          ...opened(picture),
          image: { spot: picture.image?.x !== null },
        }))
        return
      }
      const found = stored.filter((i) => i.anchored && i.path !== GLOBAL_PATH && paintAnchorOf(i).quote === quote)
      // the passage clicked names its comment; with equal quotes the owner's own comes first
      const item = found.find((i) => i.id === id) ?? found.find((i) => i.author === 'owner') ?? found[0]
      if (!item) return
      setFocus((was) => ({ ...paintAnchorOf(item), id: item.id, tick: (was?.tick ?? 0) + 1, ...opened(item) }))
    },
    [items, margin],
  )

  if (!detail) {
    if (screen === 'failed')
      return (
        <Shell>
          <EmptyState
            title="This document is not available"
            cause="The factory could not load it. Reload the page, or pick it again from Documents."
          />
        </Shell>
      )
    return peek ? (
      <div className="p-4">
        <Skeleton height={320} />
      </div>
    ) : (
      <PaneSkeleton />
    )
  }

  const { artifact } = detail
  const reviewable = artifact.kind === 'concept' || artifact.kind === 'spec'
  const revisions = artifact.revisions.map((r) => r.n)
  const comparing = compare !== undefined && other.data
  const pick = (next: { revision?: number; compare?: number }) =>
    onPick({ revision: detail.revision, compare, ...next })
  const pad = artifact.format === 'html' ? '' : peek ? 'px-4 py-6' : 'px-4 py-6 @regular:px-8 @regular:py-8'
  const part = 'flex min-h-0 min-w-0 flex-col'
  // an HTML artifact's frame scrolls itself and fills its pane; Markdown scrolls in the document's own scroll area
  const fills = paned && artifact.format === 'html'
  const column = cn(part, paned && 'flex-1', pad)
  const specContent = (
    <ArtifactContent
      key={detail.revision}
      format={artifact.format}
      content={detail.content}
      imageHosts={detail.imageHosts}
      pictures={detail.pictures}
      primary
      onPlaces={onPlaces}
      onView={setFrameView}
      // the frame's own key: on a narrow pane it sits in a scroll area that keeps a place of its own
      place={place ? `${place}:frame` : undefined}
      quotes={quotes}
      images={images}
      changes={marksOfChange}
      step={step}
      focus={focus ?? (used ? null : asked)}
      onPress={at === undefined ? undefined : onAtRead}
      atPassage={at !== undefined}
      onSelect={onSelect}
      onOpen={onOpen}
      onHeadings={setToc}
      onSection={setSection}
      jump={jump}
      cleared={cleared}
      stacked={stacked}
      reading={reading}
    />
  )
  const folded = unfolded ? [] : items.filter((i) => i.id !== focus?.id && isSeenAnswer(i, seenAt?.at ?? null))
  const shownMarks = folded.length === 0 ? items : items.filter((i) => !folded.includes(i))
  const context: MarkContext = { focus, review, drafts, numbers, sources, onFocus }
  const marks = { detail, context, items: shownMarks, folded, onUnfold: () => setUnfolded(true) }
  const steps = items.filter(hasPlace).toSorted((a, b) => (numbers.get(a.id) ?? 0) - (numbers.get(b.id) ?? 0))
  const open = !margin && focus ? steps.find((step) => step.id === focus.id) : undefined
  const sheet = open ? (
    <MarkSheet item={open} context={context} steps={steps} onStep={onFocus} onClose={() => setFocus(null)} />
  ) : null
  const primaryContent = drawn ? (
    resolved.data ? (
      <ViewDocument view={resolved.data} />
    ) : resolved.isError ? (
      <EmptyState
        title="This view could not be read"
        cause="The factory could not read the figures it is bound to. Reload the page to try again."
      />
    ) : (
      <Skeleton height={320} />
    )
  ) : (
    specContent
  )
  // a revision side by side with another is a titled Section; the grid of one row stretches it to the pane for a frame
  const documents = comparing ? (
    <div className={cn('grid gap-4 @regular:grid-cols-2', fills && 'min-h-0 flex-1')}>
      {[
        { revision: detail.revision, content: primaryContent },
        {
          revision: other.data.revision,
          content: (
            <ArtifactContent
              key={other.data.revision}
              format={other.data.artifact.format}
              content={other.data.content}
              imageHosts={other.data.imageHosts}
              pictures={other.data.pictures}
              primary={false}
              quotes={[]}
              images={[]}
              focus={null}
              onSelect={onSelect}
              onOpen={onOpen}
              onHeadings={setToc}
              onSection={setSection}
              jump={null}
              cleared={0}
              stacked={stacked}
              reading={reading}
            />
          ),
        },
      ].map((side) => (
        <div key={side.revision} className={cn('grid min-w-0', fills && 'min-h-0 grid-rows-1', pad)}>
          <Section title={`Revision ${side.revision}`}>{side.content}</Section>
        </div>
      ))}
    </div>
  ) : (
    <section aria-label={`Revision ${detail.revision}`} className={cn(column, fills && 'min-h-0')}>
      {primaryContent}
    </section>
  )

  const top = margin || documentWidth === 0 ? null : <TopMarks {...marks} tops={shownPlaces} />
  const docColumn = (
    <div ref={setDocumentColumn} className={cn('@container flex min-w-0 flex-col', paned && 'h-full min-h-0')}>
      <header
        data-shot="artifact-header"
        className={cn('flex flex-col gap-2 border-b px-4 pt-5 pb-4', paned && 'px-8')}
      >
        <ArtifactMeta detail={detail} now={now} peek={peek} back={!peek && !beside} />
        <LiveLine detail={detail} plans={planState} peek={peek} />
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          {/* oxlint-disable-next-line basalt/primitive-bypass -- the record's title in Reading's detail pane and in the peek; the one PageBar is the list's; no basalt-ui gap */}
          <h1
            className="min-w-0 flex-1 basis-80 font-heading text-xl font-semibold tracking-tight text-balance"
            title={artifact.title}
          >
            {artifact.title}
          </h1>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <AskAbout
              label={artifact.title}
              value={`revision ${detail.revision}`}
              read="library"
              at={primary.dataUpdatedAt ? new Date(primary.dataUpdatedAt).toISOString() : null}
              address={`/artifacts/${id}`}
            />
            <nav aria-label="Revisions" className="flex items-center gap-2 text-sm whitespace-nowrap">
              <span className="text-muted-foreground">Revision</span>
              {revisions.map((n) =>
                beside ? (
                  <Button
                    key={n}
                    type="button"
                    variant={n === detail.revision ? 'secondary' : 'ghost'}
                    size="sm"
                    shape="icon"
                    aria-label={`Revision ${n}`}
                    aria-current={n === detail.revision ? 'page' : undefined}
                    onClick={() => pick({ revision: n })}
                  >
                    {n}
                  </Button>
                ) : (
                  <Link
                    key={n}
                    to="/artifacts/$id"
                    params={{ id }}
                    replace
                    state
                    // oxlint-disable-next-line basalt/router-search -- revision and compare are this route's own validated params, no store field holds them; no basalt-ui gap
                    search={{ revision: n, compare }}
                    aria-current={n === detail.revision ? 'page' : undefined}
                    className="min-w-6 rounded-md px-2 py-0.5 pointer-coarse:inline-flex pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:items-center pointer-coarse:justify-center text-center tabular-nums hover:bg-accent aria-[current=page]:bg-muted aria-[current=page]:font-semibold aria-[current=page]:text-foreground"
                  >
                    {n}
                  </Link>
                ),
              )}
            </nav>
            <ReadingMenu size={reading} />
            <AboutDocument
              detail={detail}
              plans={planState.data?.plans ?? []}
              others={revisions.length > 1 && !peek && !beside ? revisions.filter((n) => n !== detail.revision) : []}
              compare={compare}
              onCompare={(next) => pick({ compare: next })}
            />
            {reviewable ? <VerdictControl key={detail.revision} detail={detail} now={now} drafts={drafts} /> : null}
          </div>
        </div>
      </header>

      {tocSide ? null : <TocBar items={toc} section={section} onJump={onJump} />}
      {offered === undefined ? null : (
        <NewerVersion
          changes={newer.data}
          onShow={() => {
            setStepped(null)
            setHeld(offered)
          }}
        />
      )}
      {changes?.rewritten ? (
        <Rewritten
          changes={changes}
          since={artifact.revisions.find((r) => r.n === changes.from)?.createdAt}
          comments={items.filter((i) => i.author === 'owner')}
          onShow={onFocus}
        />
      ) : changes && changes.changes.length > 0 ? (
        <div className={cn(stacked && 'sticky top-0 z-sticky')}>
          <ChangeSteps
            changes={changes}
            format={artifact.format}
            at={stepAt}
            onStep={onStep}
            plain={plain}
            onPlain={setPlain}
          />
        </div>
      ) : null}
      {/* above the document and scrolling with it; a frame scrolls itself, so there the block has its own bounded area */}
      {!top || (paned && !fills) ? null : fills ? (
        <ScrollArea aria-label="Comments above the artifact" className="max-h-48 shrink-0">
          {top}
        </ScrollArea>
      ) : (
        top
      )}
      {fills ? (
        <div className="flex min-h-0 flex-1">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">{documents}</div>
          {margin ? (
            <FrameMargin top={frameView.top}>
              <MarginMarks {...marks} tops={shownPlaces ?? NO_PLACES} minHeight={frameView.height} />
            </FrameMargin>
          ) : null}
        </div>
      ) : paned ? (
        <div className="min-h-0 flex-1">
          <ScrollArea aria-label="Artifact" data-scroll-restoration-id="artifact-document" className="max-h-full">
            {top}
            {/* the same boxes with and without a margin: the document keeps its opened blocks and its place across 900 px */}
            <div className="flex items-start" data-marks-origin="">
              <div className="flex min-w-0 flex-1 flex-col">{documents}</div>
              {margin ? (
                <div className="w-76 shrink-0">
                  <MarginMarks {...marks} tops={shownPlaces ?? NO_PLACES} />
                </div>
              ) : null}
            </div>
          </ScrollArea>
        </div>
      ) : (
        documents
      )}
    </div>
  )
  const body = (
    <div className={cn('w-full', paned ? 'h-full' : 'grid grid-cols-[minmax(0,1fr)]')}>
      {paned ? (
        <ResizablePanelGroup
          id={`${PANES_KEY}-${panelIds.length}`}
          orientation="horizontal"
          defaultLayout={layout.defaultLayout}
          onLayoutChanged={layout.onLayoutChanged}
        >
          <ResizablePanel id="document" minSize={PANE.document} className="min-w-0">
            {docColumn}
          </ResizablePanel>
          {tocSide ? (
            <>
              <ResizableHandle aria-label="Resize Contents" />
              <ResizablePanel
                id="contents"
                panelRef={contentsPane}
                defaultSize={PANE.contentsDefault}
                minSize={PANE.contentsMin}
                collapsible
                collapsedSize={PANE.rail}
                groupResizeBehavior="preserve-pixel-size"
                onResize={trackContents}
                className="flex min-h-0 flex-col"
              >
                {contentsFolded ? (
                  <Rail
                    label="Contents"
                    icon={<ListBulletsIcon aria-hidden="true" className="size-4" />}
                    onExpand={() => contentsPane.current?.expand()}
                  />
                ) : (
                  <TocColumn
                    items={toc}
                    section={section}
                    onJump={onJump}
                    action={
                      <CollapseButton
                        label="Fold Contents away"
                        side="left"
                        onClick={() => contentsPane.current?.collapse()}
                      />
                    }
                  />
                )}
              </ResizablePanel>
            </>
          ) : null}
        </ResizablePanelGroup>
      ) : (
        docColumn
      )}
    </div>
  )
  // beside the body, not in it: the body remounts where the pane crosses PANE_PANED, and an unsent comment stays
  const composer = selected ? (
    <Composer
      key={`${selected.quote}|${selected.path}|${selected.occurrence ?? ''}`}
      thumbnail={selected.image ? sources.get(selected.image.srcHash) : undefined}
      review={review}
      revision={detail.revision}
      selected={selected}
      onDone={() => {
        setSelected(null)
        window.getSelection()?.removeAllRanges()
        setCleared((n) => n + 1)
      }}
    />
  ) : null
  if (peek)
    return (
      <>
        {body}
        {sheet ? <div className="sticky bottom-0">{sheet}</div> : null}
        {composer}
      </>
    )
  // the pane is measured before anything is drawn in it, so the document is mounted once; a pane that stacks scrolls as one
  return (
    <div ref={setFrame} className="flex h-full flex-col">
      {/* the card from below takes its own room, so a passage at the document's end still scrolls above it */}
      <div className="min-h-0 flex-1">
        {width === 0 ? null : stacked ? (
          <ScrollArea aria-label={artifact.title} className="max-h-full" data-scroll-restoration-id="artifact-document">
            {body}
          </ScrollArea>
        ) : (
          body
        )}
      </div>
      {sheet}
      {composer}
    </div>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="@container w-full">
      <div className="px-4 py-6 @regular:px-8 @regular:py-8">{children}</div>
    </div>
  )
}
