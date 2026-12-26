import type { ArtifactDetail } from '@software-factory/contract'
import { ArrowLeftIcon, ChatCircleTextIcon, ListBulletsIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Annotations, type Focus } from '@/components/artifact-comments'
import { CollapseButton, PANE, PANES_KEY, Rail, ReadingSizeControl } from '@/components/artifact-panes'
import { Composer, VerdictControl } from '@/components/artifact-panel'
import { TocBar, TocColumn } from '@/components/artifact-toc'
import { ArtifactContent, type Selected } from '@/components/artifact-content'
import { Ago } from '@/components/issue/ago'
import { ProjectChip } from '@/components/issue/project-chip'
import { AboutDocument, LiveLine } from '@/components/library/live-line'
import { format } from '@/lib/format'
import { Skeleton } from '@/components/kit/skeleton'
import { EmptyState } from '@/components/page'
import { Section } from 'basalt-ui/page'
import { NativeSelect } from 'basalt-ui/ui/select'
import { PaneSkeleton } from '@/components/reading/pane-skeleton'
import { Badge } from 'basalt-ui/ui/badge'
import { Button } from 'basalt-ui/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from 'basalt-ui/ui/popover'
import { Card } from 'basalt-ui/ui/card'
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
import { createDrafts } from '@/lib/drafts'
import { useKeptPlace } from '@/lib/kept-place'
import { placeKey } from '@/lib/tabs'
import { useWidth } from '@/lib/width'
import { type ReadingSize, setReadingSize, useReadingSize } from '@/lib/reading'
import { useNow } from 'basalt-ui'
import { useScreen } from '@/lib/screen'
import { refreshOwnerReads } from '@/lib/needs'
import { issueNumber } from '@/lib/policy'
import { markArtifactRead } from '@/lib/api'
import { queryClient } from '@/queries/client'
import { useArtifact, useArtifactPlans, useArtifactView, useIssue } from '@/queries/detail'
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
  'inline-flex min-w-0 items-center gap-1 rounded-md py-1 font-mono outline-none transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50'

/**
 * The header's first line: kind, project, who filed it, the revision shown and when the owner read it, then the way back
 * to the Issue that owns it and the Issues it concerns.
 */
function ArtifactMeta({ detail, now, peek }: { detail: ArtifactDetail; now: number; peek?: boolean }) {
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

/**
 * The header's Aa menu: the reading size, and beside another revision the one it is compared with. Its trigger is the one
 * word Aa; the size is kept per browser.
 */
function ReadingMenu({
  size,
  others,
  compare,
  onCompare,
}: {
  size: ReadingSize
  others: number[] | null
  compare: number | undefined
  onCompare: (next: number | undefined) => void
}) {
  return (
    <Popover>
      <RichTooltip title="Reading options">
        <PopoverTrigger render={<Button type="button" variant="ghost" size="sm" aria-label="Reading options" />}>
          <span aria-hidden="true" className="font-semibold">
            Aa
          </span>
        </PopoverTrigger>
      </RichTooltip>
      <PopoverContent aria-label="Reading options" align="end" className="w-80">
        <div className="grid gap-3 text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">Text size</span>
            <ReadingSizeControl size={size} onChange={setReadingSize} />
          </div>
          {others && others.length > 0 ? (
            <label className="flex items-center justify-between gap-3">
              <span className="whitespace-nowrap text-muted-foreground">Compare with</span>
              <NativeSelect
                aria-label="Compare with"
                size="sm"
                value={compare === undefined ? '' : String(compare)}
                onValueChange={(value) => onCompare(value ? Number(value) : undefined)}
                options={[
                  { value: '', label: 'None' },
                  ...others.map((n) => ({ value: String(n), label: `Revision ${n}` })),
                ]}
              />
            </label>
          ) : null}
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
  /** inside the peek panel; else the view is Reading's detail pane and its panes follow the pane's own width */
  peek?: boolean
  /** shown before the reader chose it (Reading's first item): no read mark */
  glance?: boolean
}

/** Keyed on the artifact: the writes still on their way (and the selection, the open comment) belong to one artifact only. */
export function ArtifactView(props: ArtifactViewProps) {
  return <ArtifactViewOf key={props.id} {...props} />
}

/** The pane widths (px) from which the document and the comments sit side by side, and Contents joins them. */
const PANE_PANED = 860
const PANE_TOC = 1100

function ArtifactViewOf({ id, revision, compare, onPick, peek, glance }: ArtifactViewProps) {
  const primary = useArtifact(id, revision)
  const planState = useArtifactPlans(id)
  const screen = useScreen(primary)
  // opening an artifact is the owner's look at it (a peek and a pre-chosen item are a glance): the revision shown is marked seen, and the lists refresh
  const shown = peek || glance ? undefined : primary.data?.revision
  useEffect(() => {
    if (shown === undefined) return
    void markArtifactRead(id, { revision: shown, opened: true })
      .then(() => refreshOwnerReads(queryClient, 'artifact-list', 'artifact-collections', 'library'))
      .catch(() => undefined)
  }, [id, shown])
  const other = useArtifact(id, compare, compare !== undefined)
  // a view is drawn from the factory's reads of its latest revision; an older revision, or one set beside another, shows its spec
  const latest = Math.max(0, ...(primary.data?.artifact.revisions.map((r) => r.n) ?? []))
  const drawn = primary.data?.artifact.format === 'view' && compare === undefined && primary.data.revision === latest
  const resolved = useArtifactView(id, drawn)
  const now = useNow(30_000)
  // words still being written (a general comment, an edit, a verdict note) outlive the pane switch below, which builds its panes anew
  const [drafts] = useState(createDrafts)
  const [selected, setSelected] = useState<Selected | null>(null)
  const [cleared, setCleared] = useState(0)
  const [focus, setFocus] = useState<Focus | null>(null)
  const [frame, setFrame] = useState<HTMLDivElement | null>(null)
  const width = useWidth(frame)
  // the peek is a glance: only the reader's own pane keeps a place
  const place = peek || !primary.data ? null : placeKey(id, primary.data.revision)
  useKeptPlace(frame, place)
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
  // the document and the comments scroll apart only where they sit side by side
  const stacked = !paned
  const reading = useReadingSize()
  // the panes' sizes are kept per browser, in one layout for three panes and one for two
  const panelIds = tocSide ? ['document', 'contents', 'comments'] : ['document', 'comments']
  const layout = useDefaultLayout({
    id: `${PANES_KEY}-${panelIds.length}`,
    panelIds,
    storage: window.localStorage,
  })
  const contentsPane = usePanelRef()
  const commentsPane = usePanelRef()
  const [folded, setFolded] = useState({ contents: false, comments: false })
  const track = (pane: 'contents' | 'comments') => (size: PanelSize) => {
    const now = size.inPixels <= PANE.rail + 1
    setFolded((was) => (was[pane] === now ? was : { ...was, [pane]: now }))
  }
  const onJump = useCallback((to: string) => setJump((was) => ({ id: to, tick: (was?.tick ?? 0) + 1 })), [])
  // a click on a card brings its passage into view in the document
  const onFocus = useCallback(
    (item: ReviewItem) =>
      setFocus((was) => ({
        ...paintAnchorOf(item),
        id: item.id,
        tick: (was?.tick ?? 0) + 1,
        scroll: true,
        edit: false,
        ...(item.image ? { image: { spot: item.image.x !== null } } : {}),
      })),
    [],
  )

  const detail = primary.data
  const items = useMemo(() => (detail ? reviewItems(detail, review.pending) : []), [detail, review.pending])
  const quotes = useMemo(() => highlightAnchors(items), [items])
  const images = useMemo(() => imageComments(items), [items])
  // the sources of the artifact's pictures by hash: what a picture comment's card shows as its thumbnail
  const sources = useMemo(
    () =>
      detail ? pictureSources(detail.content, detail.artifact.format, detail.pictures) : new Map<string, string>(),
    [detail],
  )
  // a click on a highlighted passage opens its comment: for the owner's own, in edit mode; the passage is already in view
  const onOpen = useCallback(
    (quote: string, id?: string) => {
      // as on the cards, only a stored comment takes the focus: a `pending:` id is gone once the server's is read back
      const stored = items.filter((i) => !i.id.startsWith('pending:'))
      // a badge or a pin on a picture names its comment
      const picture = id ? stored.find((i) => i.id === id && i.image && i.anchored) : undefined
      if (picture?.image) {
        const edit = picture.author === 'owner'
        setFocus((was) => ({
          ...paintAnchorOf(picture),
          id: picture.id,
          tick: (was?.tick ?? 0) + 1,
          scroll: false,
          edit,
          image: { spot: picture.image?.x !== null },
        }))
        return
      }
      const found = stored.filter((i) => i.anchored && i.path !== GLOBAL_PATH && paintAnchorOf(i).quote === quote)
      // the passage clicked names its comment; with equal quotes the owner's own comes first
      const item = found.find((i) => i.id === id) ?? found.find((i) => i.author === 'owner') ?? found[0]
      if (!item) return
      const edit = item.author === 'owner'
      setFocus((was) => ({ ...paintAnchorOf(item), id: item.id, tick: (was?.tick ?? 0) + 1, scroll: false, edit }))
    },
    [items],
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
      // the frame's own key: on a narrow pane it sits in a scroll area that keeps a place of its own
      place={place ? `${place}:frame` : undefined}
      quotes={quotes}
      images={images}
      focus={focus}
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

  const docColumn = (
    <div className={cn('@container flex min-w-0 flex-col', paned && 'h-full min-h-0')}>
      <header
        data-shot="artifact-header"
        className={cn('flex flex-col gap-2 border-b px-4 pt-5 pb-4', paned && 'px-8')}
      >
        <ArtifactMeta detail={detail} now={now} peek={peek} />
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
            <nav aria-label="Revisions" className="flex items-center gap-2 text-sm whitespace-nowrap">
              <span className="text-muted-foreground">Revision</span>
              {revisions.map((n) => (
                <Link
                  key={n}
                  to="/artifacts/$id"
                  params={{ id }}
                  replace
                  state
                  // oxlint-disable-next-line basalt/router-search -- revision and compare are this route's own validated params, no store field holds them; no basalt-ui gap
                  search={{ revision: n, compare }}
                  aria-current={n === detail.revision ? 'page' : undefined}
                  className="min-w-6 rounded-md px-2 py-0.5 text-center tabular-nums hover:bg-accent aria-[current=page]:bg-muted aria-[current=page]:font-semibold aria-[current=page]:text-foreground"
                >
                  {n}
                </Link>
              ))}
            </nav>
            <ReadingMenu
              size={reading}
              others={revisions.length > 1 && !peek ? revisions.filter((n) => n !== detail.revision) : null}
              compare={compare}
              onCompare={(next) => pick({ compare: next })}
            />
            <AboutDocument detail={detail} plans={planState.data?.plans ?? []} />
            {reviewable ? <VerdictControl key={detail.revision} detail={detail} now={now} drafts={drafts} /> : null}
          </div>
        </div>
      </header>

      {tocSide ? null : <TocBar items={toc} section={section} onJump={onJump} />}
      {fills ? (
        <div className="flex min-h-0 flex-1 flex-col">{documents}</div>
      ) : paned ? (
        <div className="min-h-0 flex-1">
          <ScrollArea aria-label="Artifact" data-scroll-restoration-id="artifact-document" className="max-h-full">
            {documents}
          </ScrollArea>
        </div>
      ) : (
        documents
      )}
    </div>
  )
  const commentsBody = (
    <Annotations
      detail={detail}
      drafts={drafts}
      items={items}
      review={review}
      focus={focus}
      now={now}
      sources={sources}
      onFocus={onFocus}
      scrollId={paned ? 'artifact-comments' : undefined}
      action={
        paned ? (
          <CollapseButton label="Fold Comments away" side="right" onClick={() => commentsPane.current?.collapse()} />
        ) : undefined
      }
    />
  )
  const commentCount = items.filter((i) => i.revision === detail.revision).length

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
                onResize={track('contents')}
                className="flex min-h-0 flex-col"
              >
                {folded.contents ? (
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
          <ResizableHandle aria-label="Resize Comments" />
          <ResizablePanel
            id="comments"
            panelRef={commentsPane}
            defaultSize={PANE.commentsDefault}
            minSize={PANE.commentsMin}
            collapsible
            collapsedSize={PANE.rail}
            groupResizeBehavior="preserve-pixel-size"
            onResize={track('comments')}
            className="flex min-h-0 flex-col"
          >
            <CommentsPane>
              {folded.comments ? (
                <Rail
                  label="Comments"
                  count={commentCount}
                  icon={<ChatCircleTextIcon aria-hidden="true" className="size-4" />}
                  onExpand={() => commentsPane.current?.expand()}
                />
              ) : (
                commentsBody
              )}
            </CommentsPane>
          </ResizablePanel>
        </ResizablePanelGroup>
      ) : (
        <>
          {docColumn}
          <CommentsPane>{commentsBody}</CommentsPane>
        </>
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
        {composer}
      </>
    )
  // the pane is measured before anything is drawn in it, so the document is mounted once; a pane that stacks scrolls as one
  return (
    <div ref={setFrame} className="h-full">
      {width === 0 ? null : stacked ? (
        <ScrollArea aria-label={artifact.title} className="max-h-full" data-scroll-restoration-id="artifact-document">
          {body}
        </ScrollArea>
      ) : (
        body
      )}
      {composer}
    </div>
  )
}

/** The comments beside the document or under it, on the card surface that sets them apart from the page. */
function CommentsPane({ children }: { children: React.ReactNode }) {
  return (
    <Card pane flush className="min-w-0" render={<aside aria-label="Comments" />}>
      {children}
    </Card>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="@container w-full">
      <div className="px-4 py-6 @regular:px-8 @regular:py-8">{children}</div>
    </div>
  )
}
