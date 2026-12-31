import { Loading } from '@/components/loading'
import type { MarkView, ThreadView } from '@software-factory/contract'
import { createFileRoute, linkOptions, useLocation, useRouter } from '@tanstack/react-router'
import { cn, notify, useControl, useNow } from 'basalt-ui'
import { useHotkey } from 'basalt-ui/shell'
import { batchWrites, navTarget } from 'basalt-ui/router'
import { Page as BasaltPage, PageBar, SplitPage, useSizeClass } from 'basalt-ui/page'
import { Page, Missing } from '@/components/page'
import { AgentLine } from '@/components/talk/agent-line'
import { AddRoom, RoomActs, RoomPane, useBeside } from '@/components/talk/beside'
import { NotesTab } from '@/components/talk/notes-tab'
import { WritingBox } from '@/components/talk/box'
import { ChatHead } from '@/components/talk/chat-head'
import { ChatFor } from '@/components/talk/chat-menu'
import { ChatFigure } from '@/components/talk/figure'
import { AgentAsked, ChatAsked, QuestionDock, type Step } from '@/components/questions/card'
import { Talk } from '@/components/talk/conversation'
import { useModelPicker } from '@/components/talk/model-picker'
import { useOutbox } from '@/components/talk/outbox'
import { PlanTab } from '@/components/talk/plan-tab'
import { ResultTab, SentPoints } from '@/components/talk/result-tab'
import { ResultsTab } from '@/components/talk/results-tab'
import { WorkTab } from '@/components/talk/work-tab'
import { SideScroll, TabRow } from '@/components/talk/side'
import { SideStrip } from '@/components/talk/side-strip'
import { TalkPage } from '@/components/talk/talk-page'
import { lastChat } from '@/lib/about'
import { isTalk, SEVERAL_PRODUCTS } from '@/lib/chats-page'
import { JUST_TALK } from '@/lib/for-picker'
import { choiceBefore, modelNote, type ModelChoice } from '@/lib/chat-model'
import {
  ApiError,
  markThreadRead,
  retryThread,
  sendThreadMessage,
  setThreadSeat,
  stopRhythm,
  stopThread,
  writesRefused,
} from '@/lib/api'
import { besideRoom } from '@/lib/beside'
import { productPath, usePathAbove } from '@/lib/path'
import { talkControls } from '@/lib/filters'
import {
  askedOf,
  closerOf,
  openAsks,
  type QuestionAsk,
  CHATS_OFF,
  addToDraft,
  draftStore,
  sideStore,
  useDraftAdded,
  openMessage,
  placeIn,
  placeStore,
  visitStore,
  firstNew,
  messageAnchor,
  newSinceWords,
  type KeptPlace,
  plansInOrder,
  refusalOf,
  talkItems,
  type SideTab,
  tabOf,
  type TalkTab,
  type LookFor,
  underOf,
  unseenCount,
  messageBody,
  waitingWords,
} from '@/lib/talk'
import { chatQuestionKey, keepQuestionDraft } from '@/lib/outbox'
import { pointsText } from '@/lib/points'
import { issueNumber, marksOfResult, sideView } from '@/lib/result'
import { dayOf, differently, stripShown, workGroups } from '@/lib/chat-work'
import { atWorkQuery } from '@/queries/now'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { isPlainClick, peekTarget } from '@/lib/peek'
import { turnsWork } from '@/lib/work-lines'
import { useStory } from '@/queries/story'
import {
  useAllThreads,
  holdFrom,
  threadKey,
  useOlder,
  useResults,
  useThread,
  useThreadDocuments,
  useThreadNotes,
  useThreads,
  useVisit,
} from '@/queries/threads'
import { Button } from 'basalt-ui/ui/button'
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'

// the document reader and its Markdown are a chunk of their own, loaded when a document is opened
const OpenDocument = lazy(async () => ({ default: (await import('@/components/talk/docs-tab')).OpenDocument }))

/** One chat: the talk, and beside it what it is about. */
export const Route = createFileRoute('/chats/$id')({
  validateSearch: talkControls.validateSearch,
  search: { middlewares: talkControls.middlewares },
  component: ChatPage,
})

const CHATS = { label: 'All chats', href: navTarget(linkOptions({ to: '/chats' })) }
const TALKS = { label: JUST_TALK, href: navTarget(linkOptions({ to: '/chats/$id', params: { id: 'talk' } })) }

/**
 * A room address under `/chats/talk/`, from when the one talk stood there: it leads to that chat's number, or to the
 * page of the talks where no chat was that one.
 */
function OldTalkAddress() {
  const router = useRouter()
  const href = useLocation({ select: (location) => location.href })
  const threads = useAllThreads().data
  useEffect(() => {
    if (!threads) return
    const standing = threads.threads.find((chat) => chat.standing)?.thread
    router.history.replace(standing === undefined ? '/chats/talk' : href.replace('/chats/talk/', `/chats/${standing}/`))
  }, [threads, href, router])
  return (
    <Page>
      <PageBar title={JUST_TALK} />
      <Loading height={160} />
    </Page>
  )
}

function ChatPage() {
  const { id } = Route.useParams()
  const path = useLocation({ select: (location) => location.pathname })
  if (id === 'talk') return path.replace(/\/$/, '') === '/chats/talk' ? <TalkPage /> : <OldTalkAddress />
  const thread = /^[1-9]\d{0,9}$/.test(id) ? Number(id) : null
  if (thread === null) return <NoChat />
  // another chat is another conversation: its draft, its place and what it still sends are its own
  return <Chat key={thread} thread={thread} />
}

function NoChat() {
  const off = useThreads().data?.on.length === 0
  return (
    <Page>
      <PageBar title="Chat" parent={CHATS} />
      {off ? (
        <Missing says="Chats are off" why={CHATS_OFF} />
      ) : (
        <Missing
          says="No chat here"
          why="Its number is not one of the chats that are on."
          action={{ label: 'All chats', href: navTarget(linkOptions({ to: '/chats' })) }}
        />
      )}
    </Page>
  )
}

/** How close to the oldest message held the reader has to be for the page before it to be read. */
const NEAR_TOP = 5
/** Fewer lines than this may not fill the talk. */
const FILL_ITEMS = 12

function Chat({ thread }: { thread: number }) {
  const client = useQueryClient()
  const query = useThread(thread)
  const added = useDraftAdded(thread)
  const older = useOlder(thread)
  const { visit, held: heldToLine } = useVisit(thread, query)
  const threads = useThreads().data
  const names = threads?.on
  const data = query.data
  // the product it is one of stands above its name, as the path has it; a chat over none stands among all chats
  const owner = data?.product ?? null
  const none = data !== undefined && isTalk(data) ? TALKS : CHATS
  const above = owner === null ? none : productPath(owner, names?.find((one) => one.product === owner)?.name ?? owner)
  usePathAbove(above)
  const { pending, refused, unreachable, put, drop } = useOutbox(thread, async (one) => {
    await sendThreadMessage(thread, messageBody(one))
    await Promise.all([
      client.invalidateQueries({ queryKey: threadKey(thread) }),
      client.invalidateQueries({ queryKey: ['plan-words'] }),
    ])
  })
  // the plan he said he wants to change, a chip on the box until the message goes
  const [changing, setChanging] = useState<{ plan: string; name: string } | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const wantsBox = useRef(false)
  const [notRetried, setNotRetried] = useState<string | null>(null)
  /** Stores what answers from his next message and shows it at once. */
  const seat = async (choice: ModelChoice | null) => {
    const set = await setThreadSeat(thread, choice)
    client.setQueryData<ThreadView>(threadKey(thread), (held) => held && { ...held, seat: set.seat })
    await client.invalidateQueries({ queryKey: threadKey(thread) })
    return set.seat
  }
  const notSet = (error: unknown) =>
    notify('error', {
      title: 'Model not changed',
      message: (error instanceof ApiError ? error.detail : null) ?? 'The factory did not answer. Try it again.',
    })
  /** `before`: what Undo puts back */
  const pickModel = (choice: ModelChoice | null, before: ModelChoice | null) =>
    seat(choice).then(
      ({ next }) =>
        notify('success', {
          message: `From the next message: ${next.name}`,
          undo: { revert: () => void seat(before).catch(notSet) },
        }),
      notSet,
    )
  // read each second only while its agent is at work; a hidden tab is skipped by the ticker
  const atWork = data?.agent != null && data.agent.state !== 'resting'
  const story = useStory(`thread-${thread}`, atWork)
  const model = useModelPicker(
    data ? choiceBefore(data.seat) : null,
    modelNote({ working: data?.agent?.state === 'working', fresh: data?.seat.switch === 'fresh_agent' }),
    (choice) => void (data && pickModel(choice, choiceBefore(data.seat))),
  )
  const now = useNow(1_000)
  const work = turnsWork(data?.messages ?? [], story.data?.entries ?? [], story.data?.helpers ?? [], now)
  const [stopping, setStopping] = useState(false)
  const [ending, setEnding] = useState(false)
  const entries = story.data?.entries
  const items = useMemo(() => {
    // the story reaches back further than the messages held
    const from = data?.more ? Date.parse(data.messages[0]?.storedAt ?? '') : 0
    const tidied = (entries ?? []).flatMap((entry) =>
      entry.kind === 'compaction' && Date.parse(entry.from) >= from ? [Date.parse(entry.from)] : [],
    )
    return talkItems(data?.messages ?? [], data?.own ?? [], pending, {
      renewals: data?.renewals ?? [],
      tidied,
      ended: data?.ended && data.endedAt ? { ...data.ended, at: data.endedAt } : undefined,
    })
  }, [data, entries, pending])
  // the line over the first of them, once the message he had read is held
  const fresh = visit !== null && heldToLine ? firstNew(items, visit) : null
  // a refused answer answered nothing
  const asked = useMemo(
    () =>
      askedOf(
        data?.messages ?? [],
        pending.filter((one) => !refused.has(one.id)),
      ),
    [data, pending, refused],
  )
  // the cards this tab drew, so one answered in another place says so instead of vanishing
  const [drawn, setDrawn] = useState<ReadonlyMap<number, QuestionAsk>>(new Map())
  // the questions he closed from here
  const [closedHere, setClosedHere] = useState<ReadonlySet<number>>(new Set())
  const openOwn = openAsks(
    data?.messages ?? [],
    pending.filter((one) => !refused.has(one.id)),
    data?.asked ?? null,
  )
  if (openOwn.some((one) => !drawn.has(one.n)))
    setDrawn(new Map([...drawn, ...openOwn.map((one) => [one.n, one] as const)]))
  const elsewhere = [...drawn.values()].flatMap((one) => {
    const closer = closedHere.has(one.n) ? undefined : closerOf(data?.messages ?? [], one.n)
    return closer ? [{ ask: one, said: closer.answers === one.n ? closer.text : 'in a message' }] : []
  })
  // the factory holds an answer to it: his unsent words on its card are done with
  useEffect(() => {
    const messages = data?.messages ?? []
    const closed = [...askedOf(messages, []).values()].flatMap(({ n, open }) => (open ? [] : [n]))
    const gone = [...drawn.keys()].filter((n) => closerOf(messages, n))
    for (const n of [...closed, ...gone]) keepQuestionDraft(chatQuestionKey(thread, n), '')
  }, [data, drawn, thread])
  const [linked, setLinked] = useState<string>()
  const wide = useSizeClass() === 'expanded'
  const [tabAt, setTab] = useControl(talkControls.field.tab)
  const tab = tabOf(tabAt)
  const [workView, setWorkView] = useControl(talkControls.field.order)
  const [askedPlan, setAskedPlan] = useControl(talkControls.field.plan)
  const [folds, setFolds] = useControl(talkControls.field.fold)
  const [at, setAt] = useControl(talkControls.field.at)
  const [behind, setBehind] = useControl(talkControls.field.behind)
  // the room at the chat's right, by its address; `behind`: one of the chat's own tabs stands over it
  const room = useLocation({ select: (location) => besideRoom(location.pathname) })
  const moveRoom = useBeside(String(thread))
  const [offering, setOffering] = useState(false)
  useHotkey('B', () => setOffering(true), { meta: { name: 'Put a room beside' } })
  const [full, setFull] = useControl(talkControls.field.full)
  const [askedIssue, setAskedIssue] = useControl(talkControls.field.issue)
  const [pointsOf, setPointsOf] = useControl(talkControls.field.points)
  const [openDoc, setDoc] = useControl(talkControls.field.doc)
  const [askedRev, setRev] = useControl(talkControls.field.rev)
  const documents = useThreadDocuments(thread)
  const docs = documents.data?.artifacts
  /** The Documents tab at one document, or at its list; one step of history. */
  const showDocument = (doc: string, rev?: number) =>
    batchWrites(() => {
      setTab('result')
      setAskedIssue('')
      setPointsOf('')
      if (room) setBehind('yes')
      setDoc(doc)
      setRev(rev === undefined ? '' : String(rev))
    })
  const show = useRef(showDocument)
  const listed = useRef<ReadonlySet<string>>(new Set())
  useEffect(() => {
    show.current = showDocument
    listed.current = new Set(docs?.map((one) => one.id))
  })
  // a link to a document in this chat opens it beside the talk, before the peek or the router takes the click
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (!isPlainClick(event)) return
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target || !anchor.closest('[data-documents-here]')) return
      const url = new URL(anchor.href)
      const target = url.origin === window.location.origin ? peekTarget(url.pathname, url.searchParams) : null
      // one the tab does not list (a card of a document of no open product) opens in the peek
      if (target?.kind !== 'artifact' || !listed.current.has(target.id)) return
      event.preventDefault()
      show.current(target.id, target.revision)
    }
    window.addEventListener('click', onClick, true)
    return () => window.removeEventListener('click', onClick, true)
  }, [])
  const results = useResults(thread)
  const notes = useThreadNotes(thread).data
  // a talk stands alone, whatever the address says of tabs, folds and results
  const ofTalk = data !== undefined && isTalk(data)
  // at the desk only its notes stand over a room of Just talk, which has no other tab of its own
  const roomShown = room !== null && (behind === 'no' || (ofTalk && wide && tab !== 'notes'))
  const atWorkRead = useQuery(atWorkQuery)
  const groups = workGroups(data?.work ?? [], atWorkRead.data?.agents ?? [])
  const openWork = groups.asks.length + groups.atWork.length + groups.canStart.length + groups.cannotStart.length > 0
  const [sideChoice, setSideChoice] = useControl(sideStore(thread))
  const anyWork = openWork || groups.done.length > 0 || (data?.plans.length ?? 0) > 0
  const view = sideView({
    talk: ofTalk,
    lines: results.data?.lines,
    asked: askedIssue,
    tab,
    full: full === 'yes' && !roomShown,
    wide,
    work: anyWork ? (openWork ? 'open' : 'done') : 'none',
    docs: documents.isError || (docs?.length ?? 0) > 0 || openDoc !== '',
    notes: (notes?.version ?? 0) > 0,
  })
  const { lines, line: result, shownTab, side, tabs } = view
  const talkShown = !roomShown && shownTab === 'talk'
  // nothing beside the talk: it stands alone
  const alone = side === null && !room
  // a fold is of what stands at the right
  const atRight = roomShown ? 'room' : (side ?? 'talk')
  // a fold wants something at the right
  const foldable = !alone && (!ofTalk || room !== null)
  const router = useRouter()
  // one step of history, so Back returns to the talk as it was
  const openOn = (issue: string) =>
    batchWrites(() => {
      setSideChoice('open')
      setTab('result')
      if (room) setBehind('yes')
      setDoc('')
      setRev('')
      setAskedIssue(issue)
      setPointsOf('')
    })
  const openPoints = (n: number) => {
    const issue = data?.messages.find((m) => m.n === n)?.points?.issue
    if (issue === undefined) return
    batchWrites(() => {
      setSideChoice('open')
      setTab('result')
      setDoc('')
      setRev('')
      setAskedIssue(String(issue))
      if (room) setBehind('yes')
      setPointsOf(String(n))
    })
  }
  const titleOf = (issue: number) =>
    lines.find((line) => issueNumber(line) === String(issue))?.title ?? `Issue ${issue}`
  const marked = (marks: readonly MarkView[]) => {
    const found = lines.find((line) => marksOfResult(marks, thread, line.look).length > 0)
    return found ? { title: found.title, open: () => openOn(issueNumber(found)) } : null
  }
  const look = (under: LookFor) => {
    if (under.kind === 'line') return null
    const found = lines.find((line) =>
      under.kind === 'issue' ? issueNumber(line) === under.number : line.planRef === under.plan,
    )
    if (!found) return null
    return () => openOn(issueNumber(found))
  }
  // Escape goes back to where Full size was pressed; a cold link has nowhere to go back to
  const closeFull = () => (router.history.canGoBack() ? router.history.back() : setFull('no'))
  const folded = foldable && folds.includes(atRight)
  // a room and an open document want more width than the side: they stand in a split the reader sizes
  const split = !alone && (room !== null || (side === 'result' && openDoc !== ''))
  const strip =
    wide &&
    !alone &&
    !split &&
    !folded &&
    !ofTalk &&
    !view.covers &&
    stripShown({ choice: sideChoice, groups, asked: tab !== 'talk' || askedIssue !== '' || askedPlan !== '' })
  const toggleFold = () => setFolds(folded ? folds.filter((one) => one !== atRight) : [...folds, atRight])
  /** A message of his from here: it closes every question it answers, so none of them says "elsewhere". */
  const say = (one: Parameters<typeof put>[0]) => {
    setClosedHere(
      new Set([...closedHere, ...(one.answers === undefined ? openOwn.map((ask) => ask.n) : [one.answers])]),
    )
    put(one)
  }
  const pick = (to: number, answer: string) => {
    // a second tap sends nothing
    if (openOwn.some((ask) => ask.n === to)) say({ text: answer, answers: to })
  }
  // a card that is covered or folded away takes no keys, so it is not drawn
  const cardsShown = !view.covers && (wide ? !folded : talkShown)
  const goTo = (n: number, among = items) => {
    const item = among.find(
      (one) =>
        (one.kind === 'message' && (one.message.n === n || one.replies.some((reply) => reply.n === n))) ||
        // a comment stands in the line of its document
        (one.kind === 'comments' && [...one.messages, ...one.notes].some((message) => message.n === n)),
    )
    // unset first, so the same place is gone to again
    setLinked(undefined)
    requestAnimationFrame(() => {
      setLinked(item?.id)
      requestAnimationFrame(() =>
        document.querySelector(`[data-testid="talk-message"][data-n="${n}"]`)?.scrollIntoView({ block: 'nearest' }),
      )
    })
  }
  const under = useMemo(() => underOf(data?.messages ?? [], data?.own ?? []), [data])
  const plans = useMemo(() => (data ? plansInOrder(data) : []), [data])
  // after whichever render draws the box: the tab or the fold that brings it back commits later than the click
  useEffect(() => {
    const box = wantsBox.current
      ? boxRef.current?.querySelector<HTMLTextAreaElement>('textarea:not([aria-hidden])')
      : null
    if (!box) return
    wantsBox.current = false
    box.focus()
  })
  const showTab = (next: TalkTab) =>
    batchWrites(() => {
      setTab(next)
      if (room) setBehind('yes')
    })
  const showTalk = () => {
    if (!wide) showTab('talk')
    else if (folded) toggleFold()
  }
  /** The talk at one message, older pages read until it is held. */
  const showMessage = (n: number) => {
    showTalk()
    holdFrom(client, thread, n).then(
      (held) => goTo(n, talkItems(held?.messages ?? [], held?.own ?? [], pending)),
      () => setNotRetried('That message could not be read. Once more?'),
    )
  }
  const cards = [
    ...openOwn.map((ask) => ({
      key: `chat-${ask.n}`,
      render: (step: Step) => (
        <ChatAsked
          name={data?.title ?? ''}
          thread={thread}
          ask={ask}
          capped
          step={step}
          under={
            <Button variant="link" className="justify-self-start" onClick={() => showMessage(ask.n)}>
              Show it in the chat
            </Button>
          }
          onPick={(said, own) => (own ? say({ text: said }) : pick(ask.n, said))}
        />
      ),
    })),
    ...(data?.questions ?? []).map((one) => ({
      key: one.id,
      render: (step: Step) => (
        <AgentAsked
          question={one}
          step={step}
          onDone={() => void client.invalidateQueries({ queryKey: threadKey(thread) })}
        />
      ),
    })),
  ]
  const newest = data?.messages.at(-1)?.n
  const taken = visit !== null
  // the chat a chip goes to is the one he was in last
  const there = data !== undefined && names?.length !== 0
  useEffect(() => {
    if (there) lastChat.set(thread)
  }, [there, thread])
  useEffect(() => {
    // his read mark; a page with no way to write (opened on the server's host) sends none
    // after the visit's mark is taken: the read this posts would hide what is new
    if (taken && newest !== undefined && !writesRefused())
      markThreadRead(thread, newest).then(
        () => client.invalidateQueries({ queryKey: ['threads'] }),
        () => undefined,
      )
  }, [client, thread, newest, taken])

  // folded looks can leave a page too short to scroll, so nothing would ask for the older one: each is asked once
  const short = data?.more === true && items.length < FILL_ITEMS && items.some((one) => one.kind === 'looks')
  const oldestHeld = data?.messages[0]?.n
  const filledFrom = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!short || filledFrom.current === oldestHeld) return
    filledFrom.current = oldestHeld
    older()
  }, [short, oldestHeld, older])

  // a link to one message: the chat is read, older pages too, until it is held, then the chat stands at it
  const readFor = useRef('')
  useEffect(() => {
    // beside a chat `at` is the room's hour
    const n = Number(at)
    if (room) return
    if (!at) readFor.current = ''
    // a cached chat is older than the link may be: the read under way decides
    if (!at || !data || query.isFetching) return
    const held = data.messages.some((m) => m.n === n)
    const oldest = data.messages[0]?.n ?? 0
    const behind = data.more && oldest > n
    if (!held && (behind || n > (data.messages.at(-1)?.n ?? 0))) {
      // each read is asked once: a failed one is not repeated, and the link stays
      const read = behind ? `${at} before ${oldest}` : `${at} newest`
      if (readFor.current !== read) {
        readFor.current = read
        if (behind) older()
        else void query.refetch()
        return
      }
      if (behind) return
    }
    // in a frame of its own: the chat is drawn first
    const frame = requestAnimationFrame(() => {
      if (held) goTo(n)
      setAt('')
    })
    return () => cancelAnimationFrame(frame)
  })

  useHotkey('Mod+.', toggleFold, { enabled: wide && foldable && !view.covers, meta: { name: 'Fold the talk away' } })

  // the last read stays held when the chats go off: the list's empty answer is what says so
  if (names?.length === 0) return <NoChat />
  if (!data) {
    if (query.error instanceof ApiError && query.error.status === 404) return <NoChat />
    return (
      <Page>
        <PageBar title="Chat" parent={CHATS} />
        <Loading height={160} />
      </Page>
    )
  }
  const [first, ...others] = data.products.map((slug) => names?.find((one) => one.product === slug)?.name ?? slug)
  // a refused message is picked up by nothing
  const waiting = pending.find((one) => !refused.has(one.id))
  const open = waiting
    ? { storedAt: new Date(waiting.at).toISOString(), takenAt: null, heldWhy: null, state: 'received' as const }
    : openMessage(data.messages)
  // one line over the box: what the agent is at, else the agents the chat waits for, else the chat's own sentence
  const said = data.state === 'waits' && data.sentence !== data.head ? (data.sentence ?? null) : null
  const waitsFor = data.endedAt === null ? (waitingWords(data, now) ?? said) : null
  /** A press on the chat: the read follows at once, and a refusal is said under the talk. */
  const act = (press: Promise<unknown>, failed: string): Promise<unknown> => {
    setNotRetried(null)
    return press.then(
      () => client.invalidateQueries({ queryKey: threadKey(thread) }),
      (error: unknown) =>
        setNotRetried(refusalOf(error)?.replace(/^Not sent:/, `${failed}:`) ?? `${failed}. Once more?`),
    )
  }

  const addRoom = <AddRoom open={offering} onOpen={setOffering} onPick={(next) => moveRoom({ room: next })} />
  const head = (
    <ChatHead
      thread={thread}
      chat={data}
      products={
        data.newProduct !== null
          ? `${data.newProduct} · no repo yet`
          : ofTalk
            ? JUST_TALK
            : first === undefined
              ? SEVERAL_PRODUCTS
              : others.length > 1
                ? `${first} and ${others.length} more`
                : [first, ...others].join(', ')
      }
      {...(alone ? { acts: addRoom } : {})}
    />
  )

  // read as the pane is drawn, not once a visit: a change of tab or a fold draws it again
  const talk = () => (
    <TalkPane thread={thread} lined={fresh !== null} end={items.at(-1)?.id}>
      {({ kept, at, draft, place }) => (
        <div
          className="mx-auto flex h-full min-h-0 w-full max-w-180 flex-1 flex-col gap-2 px-3 pb-2"
          // a link to a document opens beside the talk, where something stands beside it
          {...(ofTalk ? { 'data-shot': 'talk' } : { 'data-documents-here': true })}
        >
          {/* narrower than the split, the head stands over the tabs */}
          {wide || (tabs.length === 1 && !room) ? head : null}
          <Talk
            talk={ofTalk ? thread : null}
            documents={docs}
            {...(data.figure ? { figure: <ChatFigure figure={data.figure} /> } : {})}
            items={items}
            acted={{
              thread,
              under,
              look,
              marked,
              pointed: lines.length > 0 ? openPoints : null,
              titleOf,
              planBeside: wide && !folded && !strip && !roomShown && side === 'work',
              compact: !wide,
              onChangePlan: (plan) => {
                setChanging(plan)
                wantsBox.current = true
              },
            }}
            work={work}
            refused={refused}
            onDrop={drop}
            linked={linked}
            {...(fresh ? { newFrom: messageAnchor(fresh.n), newLabel: newSinceWords(fresh.storedAt, now) } : {})}
            asked={asked}
            place={at}
            more={data.more}
            onPlace={(where) => {
              place.set(placeIn(items, where))
              const index = where === null ? -1 : items.findIndex((item) => item.id === where.id)
              if (index >= 0 && index < NEAR_TOP) older()
            }}
            onRetry={() => void act(retryThread(thread), 'Not tried again')}
          />
          {notRetried ? <output className="block text-sm text-muted-foreground">{notRetried}</output> : null}
          {story.isError && atWork ? (
            <p className="text-sm text-muted-foreground">What it is doing could not be read.</p>
          ) : null}
          <AgentLine
            agent={data.agent}
            open={open}
            heardAt={story.data?.heardAt ?? null}
            unreachable={unreachable}
            stopping={stopping}
            onStop={() => {
              setStopping(true)
              void act(stopThread(thread), 'Not stopped').finally(() => setStopping(false))
            }}
            waiting={waitsFor}
            rhythm={data.rhythm ?? null}
            ending={ending}
            onStopRhythm={() => {
              setEnding(true)
              void act(stopRhythm(thread), 'Not stopped').finally(() => setEnding(false))
            }}
          />
          {cardsShown ? <QuestionDock cards={cards} /> : null}
          {cardsShown && openOwn.length === 0
            ? elsewhere
                .slice(-1)
                .map(({ ask, said }) => (
                  <ChatAsked
                    key={ask.n}
                    name={data.title}
                    thread={thread}
                    ask={ask}
                    answered={`Answered elsewhere: ${said}`}
                    onPick={() => undefined}
                  />
                ))
            : null}
          <div ref={boxRef}>
            <WritingBox
              key={added}
              box={thread}
              aria-label="Message"
              placeholder={
                data.endedAt
                  ? 'Write, and it opens again'
                  : data.agent?.state === 'working'
                    ? 'Add to what it does now'
                    : ofTalk
                      ? 'Say anything'
                      : `Write to ${data.title}`
              }
              defaultValue={added === 0 ? kept : draft.get()}
              onDraftChange={(text) => draft.set(text)}
              collapse
              // an ended chat takes no choice until a message opens it again
              {...(data.endedAt === null ? { model } : {})}
              choices={
                <ChatFor
                  chat={{
                    thread,
                    title: data.title,
                    product: data.product,
                    products: data.products,
                    newProduct: data.newProduct,
                  }}
                />
              }
              about={changing ? [{ id: changing.plan, label: changing.name, onRemove: () => setChanging(null) }] : []}
              onSend={(text, files, about, plan) => {
                say({
                  text,
                  ...(plan === undefined ? {} : { plan }),
                  ...(files.length > 0 ? { files } : {}),
                  ...(about.length > 0 ? { about } : {}),
                })
                setChanging(null)
                draft.set('')
              }}
            />
          </div>
        </div>
      )}
    </TalkPane>
  )

  const tabRow = (rowTabs: readonly TalkTab[], shown: TalkTab) => (
    <TabRow
      tabs={rowTabs}
      tab={shown}
      onTab={showTab}
      counts={{ result: unseenCount(docs ?? []) }}
      // the talk folds from a split; beside the side alone the button folds the side
      fold={wide && foldable && (split || folded) ? { folded, toggle: toggleFold } : undefined}
      onClose={wide && !split && !folded && !ofTalk ? () => setSideChoice('strip') : undefined}
      room={
        room
          ? {
              name: room.name,
              shown: roomShown,
              show: () => setBehind('no'),
              acts: <RoomActs room={room} onClose={() => moveRoom(null)} />,
            }
          : undefined
      }
      add={addRoom}
    />
  )
  /** A change to one of his words: the talk, with the words in the box for him to finish. */
  const writeInBox = (words: string) => {
    addToDraft(thread, words)
    showTalk()
    wantsBox.current = true
  }
  const order =
    plans.length === 0 ? null : (
      <PlanTab
        plans={plans}
        asked={askedPlan}
        onPick={setAskedPlan}
        acts={{
          thread,
          sending: new Set(pending.filter((one) => !refused.has(one.id)).map((one) => one.id)),
          onUndo: (plan, undo) => put({ id: undo.id, text: undo.text, plan }),
          onGoTo: showMessage,
        }}
        onChange={(plan) => {
          setChanging({ plan: plan.plan, name: plan.name })
          showTalk()
          wantsBox.current = true
        }}
      />
    )
  const workPane = () => (
    <SideScroll>
      <WorkTab
        groups={groups}
        agentsFailed={
          atWorkRead.error ? { message: atWorkRead.error.message, retry: () => void atWorkRead.refetch() } : null
        }
        done={data.workCounts.done}
        // a link to a plan opens it in its order, where the chat holds one
        view={workView === 'order' || (order !== null && (tabAt === 'plan' || askedPlan !== '')) ? 'order' : 'list'}
        onView={(next) =>
          batchWrites(() => {
            setTab('work')
            setWorkView(next)
            if (next === 'list') setAskedPlan('')
          })
        }
        order={order}
        day={dayOf(
          groups,
          data.messages.filter((m) => m.author === 'owner').map((m) => ({ at: m.storedAt, text: m.text })),
          now,
        )}
        onDifferently={(row) => writeInBox(differently(row))}
      />
    </SideScroll>
  )
  const sent = data.messages.find((m) => String(m.n) === pointsOf)
  const resultPane = () => {
    if (openDoc)
      return (
        <div className="flex min-h-0 flex-1 flex-col">
          <Suspense fallback={<Loading height={160} />}>
            <OpenDocument
              key={openDoc}
              id={openDoc}
              revision={Number(askedRev) || undefined}
              onRevision={(rev) => showDocument(openDoc, rev)}
              onClose={() => showDocument('')}
            />
          </Suspense>
        </div>
      )
    return (
      <SideScroll>
        {sent?.points ? (
          <SentPoints
            key={sent.n}
            message={{ ...sent, points: sent.points }}
            answers={data.messages.filter((m) => m.to === sent.n && m.kind === 'answer')}
            title={titleOf(sent.points.issue)}
            onBack={() => setPointsOf('')}
          />
        ) : result ? (
          <ResultTab
            thread={thread}
            line={result}
            full={full === 'yes'}
            onBack={() => setAskedIssue('')}
            sent={data.messages.filter((m) => String(m.points?.issue) === issueNumber(result))}
            onPoints={openPoints}
            onSendPoints={(points) => {
              put({ text: pointsText(points.points), points })
              // he reads it where he talks
              if (!wide) setTab('talk')
            }}
            onFull={() => setFull('yes')}
            onClose={closeFull}
            messageState={(mark) => data.messages.find((m) => m.n === mark.message)?.state}
          />
        ) : results.data || results.error ? (
          // the documents' own links open here, beside the talk
          <div className="flex min-w-0 flex-col gap-4" data-documents-here>
            {results.data ? null : <p className="text-sm text-muted-foreground">The results could not be read.</p>}
            <ResultsTab
              lines={lines}
              documents={docs}
              documentsFailed={documents.error && !docs ? documents.error.message : null}
              onPick={openOn}
            />
          </div>
        ) : (
          <Loading height={160} />
        )}
      </SideScroll>
    )
  }
  const pane = (shown: SideTab) => {
    if (shown === 'work') return workPane()
    if (shown === 'result') return resultPane()
    return (
      <SideScroll>
        <NotesTab thread={thread} />
      </SideScroll>
    )
  }
  const sideTabs = tabs.filter((one) => one !== 'talk')
  const sidePane = () => (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b px-3 py-1">{tabRow(sideTabs, side ?? 'talk')}</div>
      {roomShown ? <RoomPane chat={String(thread)} /> : side === null ? null : pane(side)}
    </div>
  )
  // a phone has one pane at a time: a tab row only where there is something beside the talk
  const narrow = () => (
    <div className="flex h-full min-h-0 flex-col">
      {tabs.length > 1 || room ? head : null}
      {tabs.length > 1 || room ? <div className="border-b px-3 py-1">{tabRow(tabs, shownTab)}</div> : null}
      {roomShown ? <RoomPane chat={String(thread)} /> : shownTab === 'talk' ? talk() : pane(shownTab)}
    </div>
  )
  const wideBody = () => {
    if (folded && !alone) return sidePane()
    // the talk keeps a size of its own in a split and the other pane gets the rest
    if (split)
      return (
        <SplitPage
          selected={false}
          scroll="panes"
          resize={
            room
              ? { id: 'talk-room', initial: 440, min: 400, max: 760 }
              : { id: 'talk', initial: 560, min: 400, max: 760 }
          }
          list={talk}
          detail={sidePane}
        />
      )
    return (
      // one tree with and without the side, so the box keeps its focus when a side arrives; the side is 360 wide,
      // 480 while one result is open: its picture takes his marks only from 400
      <div
        className={cn(
          'grid h-full min-h-0',
          !alone &&
            (strip
              ? 'grid-cols-[minmax(0,1fr)_auto]'
              : side === 'result' && result
                ? 'grid-cols-[minmax(0,1fr)_--spacing(120)]'
                : 'grid-cols-[minmax(0,1fr)_--spacing(90)]'),
        )}
      >
        <div className="flex min-h-0 min-w-0 flex-col">{talk()}</div>
        {alone ? null : (
          <div className="flex min-h-0 min-w-0 flex-col border-l">
            {strip ? (
              <SideStrip
                add={addRoom}
                tabs={sideTabs}
                counts={{
                  work: Object.values(data.workCounts).reduce((all, count) => all + count, 0),
                  result: lines.length + (docs?.length ?? 0),
                }}
                onOpen={(next) =>
                  batchWrites(() => {
                    setSideChoice('open')
                    showTab(next)
                  })
                }
              />
            ) : (
              sidePane()
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <BasaltPage fill>
      <PageBar title={data.title} parent={above} />
      {wide ? wideBody() : narrow()}
    </BasaltPage>
  )
}

/** What of a chat stays on the device while its pane is not drawn: the text typed and the place read. */
function TalkPane({
  thread,
  lined,
  end,
  children,
}: {
  thread: number
  /** the line of what is new stands in the talk */
  lined: boolean
  /** the last item of the talk */
  end: string | undefined
  children: (held: {
    kept: string
    at: KeptPlace | null
    draft: ReturnType<typeof draftStore>
    place: ReturnType<typeof placeStore>
  }) => React.ReactNode
}) {
  const draft = draftStore(thread)
  const place = placeStore(thread)
  const [kept] = useState(() => draft.get())
  const [at] = useState(() => place.get())
  // the line opens a talk once a visit: after that the place he went to holds, the end too, which keeps none
  const [resumed] = useState(() => visitStore(thread).get()?.stood === true)
  useEffect(() => {
    const store = visitStore(thread)
    const visit = store.get()
    if (lined && visit && !visit.stood) store.set({ ...visit, stood: true })
  }, [thread, lined])
  // further down than any talk is long: the conversation holds it at the end
  const atEnd = resumed && at === null && end !== undefined ? { id: end, offset: 1e6 } : null
  return <>{children({ kept, at: at ?? atEnd, draft, place })}</>
}
