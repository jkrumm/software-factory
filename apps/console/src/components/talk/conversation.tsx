import {
  plainText,
  type ArtifactList,
  type MarkView,
  type ThreadActView,
  type ThreadView,
} from '@software-factory/contract'
import { planPage } from '@/lib/plan-page'
import { ArrowClockwiseIcon, ArrowLineUpIcon, CheckIcon, DotsThreeIcon, PlayIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { cn } from 'basalt-ui'
import { Fragment, type ReactNode } from 'react'
import { Conversation, Message, type ConversationPlace } from 'basalt-ui/ai'
import { Markdown } from 'basalt-ui/content'
import { EmptyState, Prose } from 'basalt-ui/page'
import { Badge } from 'basalt-ui/ui/badge'
import { Button } from 'basalt-ui/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from 'basalt-ui/ui/collapsible'
import { AboutChips } from '@/components/talk/ask-about'
import { OwnChat } from '@/components/talk/own-chat'
import { Menu, MenuContent, MenuItem, MenuTrigger } from 'basalt-ui/ui/menu'
import { format } from '@/lib/format'
import { MarksMessage } from '@/components/talk/marks-message'
import { useSplit } from '@/components/talk/chat-menu'
import { Ending, EndingLines } from '@/components/talk/ending'
import { IssueCard, PlanCard } from '@/components/talk/plan-card'
import { TraceLine } from '@/components/talk/trace-line'
import {
  actKey,
  actLine,
  commentsWords,
  heldWords,
  isStuck,
  messageAnchor,
  orderWords,
  planStand,
  stateWords,
  type EndingRowOf,
  type LookFor,
  type TalkItem,
  type Under,
  questionParts,
  type Asked,
} from '@/lib/talk'
import type { TurnWork } from '@/lib/work-lines'
import { PictureRow } from './picture-strip.tsx'
import { PictureCard, ShownCard } from './shown-card.tsx'
import { Thin, Told } from './thin-line.tsx'
import { PointsThumb } from './point-layer.tsx'
import { TurnLine } from './turn-line.tsx'
import { TurnWorkView } from './turn-work.tsx'

type ChatMessage = ThreadView['messages'][number]

const clock = (at: number): string => format.time(at, { hour: '2-digit', minute: '2-digit' })

/** A message's words: Markdown with raw HTML dropped, as for any text the factory did not write. */
function Words({ text, plain }: { text: string; plain?: boolean }) {
  // his own words are shown as typed, and the closing lines that code writes hold flattened Markdown
  if (plain) return <p className="min-w-0 wrap-anywhere whitespace-pre-line">{text}</p>
  return (
    <Prose density="chat" measure={false} className="min-w-0 wrap-anywhere">
      <Markdown contentTrust="untrusted">{text}</Markdown>
    </Prose>
  )
}

const LINK = 'text-foreground underline underline-offset-2'

function Act({ act }: { act: ThreadActView }) {
  const { words, name, link, state } = actLine(act)
  return (
    <p className="min-w-0 text-sm wrap-anywhere text-muted-foreground" data-testid="talk-act">
      {words}{' '}
      {link?.to === 'document' ? (
        <Link to="/artifacts/$id" params={{ id: link.id }} className={LINK}>
          {name}
        </Link>
      ) : link?.to === 'issue' ? (
        <Link to="/issues/$id" params={{ id: link.number }} className={LINK}>
          {name}
        </Link>
      ) : link?.to === 'plan' ? (
        <Link {...planPage(link.plan)} className={LINK}>
          {name}
        </Link>
      ) : (
        <span className="text-foreground">{name}</span>
      )}
      {state ? ` · ${state}` : ''}
    </p>
  )
}

/** Who said it, when it is not the owner himself. */
const SAID_BY: Partial<Record<ChatMessage['author'], string>> = {
  host: 'Sent on the host',
  probe: 'Probe',
  factory: 'Factory',
}

const FIRST_LINE_CUT = 80
/** An answer this long is more than a phone screen: it gets a way back to its start. */
const LONG_ANSWER = 1500

/** At the foot of a long answer: the talk goes back to where it begins. */
function ToStart() {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="self-start"
      onClick={(event) =>
        event.currentTarget.closest('[data-testid="talk-message"]')?.scrollIntoView({ block: 'start' })
      }
    >
      <ArrowLineUpIcon />
      To its start
    </Button>
  )
}

/** A comment on a document and marks are messages too: one line with what they are on, opened by a click. */
function Folded({ message }: { message: ChatMessage }) {
  const first = message.text.split('\n').find((line) => line.trim() !== '') ?? ''
  const name = message.kind === 'comment' ? 'Comment' : 'Marks'
  return (
    <Collapsible>
      <CollapsibleTrigger variant="row">
        {name}: {first.replace(/^[#>*\s-]+/, '').slice(0, FIRST_LINE_CUT)}
      </CollapsibleTrigger>
      <CollapsibleContent>
        <Words text={message.text} />
      </CollapsibleContent>
    </Collapsible>
  )
}

/** What the acts of a turn are drawn as, and the chat whose cards write. */
interface Acted {
  thread: number
  /** opens the result of a card's plan or Issue; null: it has none */
  look: (under: LookFor) => (() => void) | null
  /** the result a batch of marks is on */
  marked: (marks: readonly MarkView[]) => { title: string; open: () => void } | null
  under: ReadonlyMap<string, Under | null>
  /** opens a message's points on the Result tab; null: the chat has no such tab */
  pointed: ((message: number) => void) | null
  /** the title of the result on an Issue */
  titleOf: (issue: number) => string
  /** the side shows the chat's plans */
  planBeside: boolean
  /** a phone, or a tablet: no side stands beside the talk, so what a turn ordered stays a card */
  compact: boolean
  /** he wants to say what is to change in a plan */
  onChangePlan: (plan: { plan: string; name: string }) => void
}

/** Opens a shown change on the Result tab; null where the chat's results do not hold it. */
const lookOf = (acted: Acted, ref: string) =>
  ref.startsWith('issue_') ? acted.look({ kind: 'issue', number: ref.slice('issue_'.length) }) : null

/**
 * Whether an act stands inside its turn's line rather than under it: a plain line always, a filed Issue where a side
 * shows the work, a plan where that side shows it and it does not wait for his start.
 */
function inLine(act: ThreadActView, acted: Acted): boolean {
  const under = acted.under.get(actKey(act))
  if (!under) return false
  if (under.kind === 'line') return true
  if (under.kind === 'issue') return !acted.compact
  return acted.planBeside && act.plan !== undefined && planStand(act.plan, act.state) !== 'proposed'
}

function Acts({ acts, acted }: { acts: readonly ThreadActView[]; acted: Acted }) {
  return acts.map((act) => {
    const key = actKey(act)
    const under = acted.under.get(key)
    if (!under) return null
    if (under.kind === 'line') return <Act key={key} act={act} />
    const onLook = acted.look(under)
    if (under.kind === 'issue')
      return <IssueCard key={key} thread={acted.thread} act={act} number={under.number} onLook={onLook} />
    return (
      <PlanCard
        key={key}
        thread={acted.thread}
        act={act}
        planRef={under.plan}
        later={under.later}
        beside={acted.planBeside}
        onLook={onLook}
        onChange={acted.onChangePlan}
      />
    )
  })
}

/** Of a talk: its number and its newest answer, so that a talk can start from an answer. */
type Splits = { thread: number; newest: number | null } | null
/** His message can begin a chat of its own: the factory's own asks and what went on already cannot. */
const canSplit = (message: ChatMessage): boolean =>
  message.state !== null && message.author !== 'factory' && !message.passed

function OwnChatMenu({ thread, n }: { thread: number; n: number }) {
  const split = useSplit(thread)
  return (
    <Menu>
      <MenuTrigger render={<Button variant="ghost" size="sm" aria-label="Message actions" data-basalt-hit="" />}>
        <DotsThreeIcon />
      </MenuTrigger>
      <MenuContent align="end">
        <MenuItem onClick={() => split(n)}>Continue in its own chat</MenuItem>
      </MenuContent>
    </Menu>
  )
}

/** A question in the talk: while open its card stands over the box; once closed here stay its answers, the one he tapped marked. */
function AskedHere({ message, asked }: { message: ChatMessage; asked: Asked | undefined }) {
  const open = asked?.open === true
  // the card over the box says a question of one sentence: here stays one quiet line
  if (open && questionParts(message.text).why === undefined)
    return <p className="text-sm text-muted-foreground">Asked you</p>
  const picked = asked?.picked ?? null
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      <Badge tone={open ? 'warn' : 'neutral'}>Question</Badge>
      <Words text={message.text} plain={false} />
      {open ? null : (
        <>
          <ul className="flex min-w-0 flex-col gap-1 text-sm" data-testid="question-closed">
            {message.options?.map(({ answer, means }) => {
              const leads = plainText(means) ?? ''
              const taken = answer === picked
              return (
                <li key={answer} className="flex min-w-0 items-start gap-2" aria-current={taken ? 'true' : undefined}>
                  <span className="flex h-5 w-4 shrink-0 items-center" aria-hidden="true">
                    {taken ? <CheckIcon /> : '·'}
                  </span>
                  <span className={cn('min-w-0 wrap-anywhere', taken ? 'font-medium' : 'text-muted-foreground')}>
                    {leads === '' ? answer : `${answer}: ${leads}`}
                    {taken ? <span className="sr-only"> (your answer)</span> : null}
                  </span>
                </li>
              )
            })}
          </ul>
          {picked === null ? <p className="text-xs text-muted-foreground">Closed: you wrote instead</p> : null}
        </>
      )}
    </div>
  )
}

/**
 * One turn's line, and under it what of its orders still stands as a card: a plan that waits for his start, and on a
 * phone or where no side shows it, the rest.
 */
function Ordered({
  acts,
  acted,
  said,
  work,
  time,
  menu,
}: {
  acts: readonly ThreadActView[]
  acted: Acted
  said?: string | undefined
  work: TurnWork | null
  time: string | null
  menu?: ReactNode
}) {
  // a later landing of a plan is a line under its card, and nothing where it happened
  const shown = acts.filter((act) => acted.under.get(actKey(act)))
  const inside = shown.filter((act) => inLine(act, acted))
  return (
    <>
      <TurnLine said={said} work={work} orders={orderWords(inside)} time={time} menu={menu}>
        {inside.length > 0 ? <Acts acts={inside} acted={acted} /> : null}
      </TurnLine>
      <Acts acts={shown.filter((act) => !inLine(act, acted))} acted={acted} />
    </>
  )
}

function Turn({
  message,
  replies,
  rows,
  acted,
  asked,
  work,
  onRetry,
  splits,
  nested = false,
}: {
  message: ChatMessage
  replies: ChatMessage[]
  /** an answer under its message: the message draws the one line of the turn */
  nested?: boolean
  /** of closing lines: what is drawn of them */
  rows: EndingRowOf[] | null
  asked: ReadonlyMap<number, Asked>
  work: ReadonlyMap<number, TurnWork>
  acted: Acted
  onRetry: () => void
  splits: Splits
}) {
  const own = work.get(message.n)
  // what the factory told the agent is not his message: a line across the middle, no bubble
  const { told } = message
  if (message.kind === 'note')
    return (
      <div
        data-testid="talk-message"
        data-n={message.n}
        data-anchor={messageAnchor(message.n)}
        data-shot="talk-message-note"
      >
        <TraceLine message={message} />
      </div>
    )
  const toAgent = message.state !== null
  const answers = replies.filter((reply) => reply.state === null)
  const answered = message.state === 'answered'
  // the line under the answer says when: his own message then says only what is not said there
  const worded = [SAID_BY[message.author], stateWords(message)].filter(Boolean)
  const stamped = !toAgent ? false : answers.length === 0 || worded.length > 0
  const last = answers.at(-1)
  const ownMenu =
    splits === null && canSplit(message) ? (
      // room around the button: the column's edge would cut its touch area
      <span className="flex pointer-coarse:min-h-11 pointer-coarse:items-center pointer-coarse:pr-3">
        <OwnChatMenu thread={acted.thread} n={message.n} />
      </span>
    ) : null
  const folded = message.kind === 'comment' || message.kind === 'marks'
  // what the agent showed stands as its card, not as words in a bubble
  const picture = message.author === 'thread' && message.kind === 'news' ? message.files[0] : undefined
  const card = message.shown ? (
    <ShownCard shown={message.shown} onLook={lookOf(acted, message.shown.ref)} />
  ) : picture ? (
    <PictureCard sha={picture} title={message.text} />
  ) : null
  return (
    <div
      className="flex min-w-0 flex-col gap-2"
      data-testid="talk-message"
      data-n={message.n}
      data-anchor={messageAnchor(message.n)}
      data-shot={`talk-message-${message.state}`}
    >
      {told !== undefined ? (
        <Told line={told} time={clock(Date.parse(message.storedAt))} text={message.text} />
      ) : (
        (card ?? (
          <Message from={toAgent ? 'user' : 'assistant'}>
            {message.options ? (
              <AskedHere message={message} asked={asked.get(message.n)} />
            ) : message.kind === 'question' ? (
              <Badge tone="warn">Question</Badge>
            ) : null}
            {message.options ? null : message.kind === 'marks' ? (
              <MarksMessage
                message={message.n}
                state={message.state}
                subject={acted.marked}
                fallback={<Folded message={message} />}
              />
            ) : folded ? (
              <Folded message={message} />
            ) : rows ? (
              <EndingLines rows={rows} />
            ) : (
              <div className="flex min-w-0 flex-col gap-2">
                <AboutChips about={message.about} />
                {message.points ? (
                  <>
                    <p className="text-sm font-medium wrap-anywhere">{acted.titleOf(message.points.issue)}</p>
                    <PointsThumb of={message.points} onOpen={acted.pointed ? () => acted.pointed?.(message.n) : null} />
                  </>
                ) : null}
                <Words text={message.text} plain={toAgent || message.id.startsWith('end:')} />
                <PictureRow files={message.files} />
                {!toAgent && message.text.length > LONG_ANSWER ? <ToStart /> : null}
              </div>
            )}
          </Message>
        ))
      )}
      <div
        className={`flex flex-col gap-1 empty:hidden ${told !== undefined ? 'items-center text-center' : toAgent ? 'items-end text-right' : 'items-start'}`}
      >
        {told !== undefined ? (
          // the line says when; only what still waits is said under it
          message.state !== 'answered' && stateWords(message) ? (
            <p className="text-xs text-muted-foreground">{stateWords(message)}</p>
          ) : null
        ) : stamped ? (
          <div className="flex items-center gap-1">
            <p className="text-xs text-muted-foreground tabular-nums">
              {[SAID_BY[message.author], clock(Date.parse(message.storedAt)), stateWords(message)]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {ownMenu}
          </div>
        ) : null}
        {message.heldWhy && message.state !== 'answered' ? (
          <p className="text-sm text-muted-foreground" data-testid="talk-held">
            {heldWords(message.heldWhy)}
          </p>
        ) : null}
        {isStuck(message.heldWhy) && message.state !== 'answered' && message.state !== 'stopped' ? (
          <Button variant="secondary" size="sm" onClick={onRetry}>
            <ArrowClockwiseIcon />
            Try again
          </Button>
        ) : null}
        {message.state === 'stopped' ? (
          <Button variant="secondary" size="sm" onClick={onRetry}>
            <PlayIcon />
            Go on
          </Button>
        ) : null}
        {message.passed ? (
          <p className="text-sm text-muted-foreground">
            Passed to{' '}
            <Link to="/chats/$id" params={{ id: String(message.passed.thread) }} className={LINK}>
              {message.passed.title}
            </Link>
          </p>
        ) : null}
      </div>
      {replies.map((reply) => {
        const turn = (
          <Turn
            key={reply.id}
            message={reply}
            replies={[]}
            nested
            rows={null}
            asked={asked}
            acted={acted}
            work={work}
            onRetry={onRetry}
            splits={null}
          />
        )
        // what went on in a chat of its own already stays there
        return splits && reply.kind === 'answer' && message.author !== 'factory' ? (
          <OwnChat key={reply.id} thread={splits.thread} n={message.n} newest={reply.n === splits.newest}>
            {turn}
          </OwnChat>
        ) : (
          turn
        )
      })}
      {own?.open ? <TurnWorkView work={own} /> : null}
      {toAgent ? (
        <Ordered
          acts={message.acts}
          acted={acted}
          work={own && !own.open ? own : null}
          time={answered && last ? clock(Date.parse(last.storedAt)) : null}
          menu={stamped ? null : ownMenu}
        />
      ) : nested ? (
        <Ordered acts={message.acts} acted={acted} work={null} time={null} />
      ) : (
        <Ordered
          acts={message.acts}
          acted={acted}
          said={SAID_BY[message.author]}
          work={null}
          time={clock(Date.parse(message.storedAt))}
        />
      )}
    </div>
  )
}

/** His comments on one document as one line, which opens it: how many, what became of them, which revision answers. */
function Comments({
  item,
  documents,
  acted,
  work,
  onRetry,
}: {
  item: Extract<TalkItem, { kind: 'comments' }>
  documents: ArtifactList['artifacts'] | undefined
  acted: Acted
  work: ReadonlyMap<number, TurnWork>
  onRetry: () => void
}) {
  const latest = documents?.find((one) => one.id === item.document.id)?.revisionCount ?? null
  const answered = item.messages.every((m) => m.state === 'answered')
  const words = commentsWords(item, latest)
  // what holds them or stopped them is said once, with the way on
  const held = item.messages.find((m) => m.heldWhy && m.state !== 'answered')
  const stopped = item.messages.some((m) => m.state === 'stopped')
  const last = item.messages.at(-1)
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {[...item.messages, ...item.notes].map((message) => (
        <span key={message.id} data-testid="talk-message" data-n={message.n} data-anchor={messageAnchor(message.n)} />
      ))}
      <Message from="user">
        <Link
          to="/artifacts/$id"
          params={{ id: item.document.id }}
          className="wrap-anywhere underline underline-offset-2 pointer-coarse:flex pointer-coarse:min-h-11 pointer-coarse:items-center"
          data-testid="talk-comments"
        >
          {answered ? `${words}: ${item.document.title}` : words}
        </Link>
      </Message>
      <div className="flex flex-col items-end gap-1 text-right">
        {last ? (
          <p className="text-xs text-muted-foreground tabular-nums">
            {[clock(Date.parse(last.storedAt)), answered ? null : stateWords(last)].filter(Boolean).join(' · ')}
          </p>
        ) : null}
        {held?.heldWhy ? (
          <p className="text-sm text-muted-foreground" data-testid="talk-held">
            {heldWords(held.heldWhy)}
          </p>
        ) : null}
        {held && isStuck(held.heldWhy) && !stopped ? (
          <Button variant="secondary" size="sm" onClick={onRetry}>
            <ArrowClockwiseIcon />
            Try again
          </Button>
        ) : null}
        {stopped ? (
          <Button variant="secondary" size="sm" onClick={onRetry}>
            <PlayIcon />
            Go on
          </Button>
        ) : null}
      </div>
      {item.messages.map((message) => {
        const own = work.get(message.n)
        return (
          <Fragment key={message.id}>
            {own?.open ? <TurnWorkView work={own} /> : null}
            <Ordered acts={message.acts} acted={acted} work={own && !own.open ? own : null} time={null} />
          </Fragment>
        )
      })}
    </div>
  )
}

function Item({
  item,
  work,
  acted,
  refused,
  asked,
  onRetry,
  onDrop,
  splits,
  documents,
}: {
  splits: Splits
  documents: ArtifactList['artifacts'] | undefined
  item: TalkItem
  asked: ReadonlyMap<number, Asked>
  work: ReadonlyMap<number, TurnWork>
  acted: Acted
  refused: ReadonlyMap<string, string>
  onRetry: () => void
  onDrop: (id: string) => void
}) {
  if (item.kind === 'comments')
    return <Comments item={item} documents={documents} acted={acted} work={work} onRetry={onRetry} />
  if (item.kind === 'message')
    return (
      <Turn
        message={item.message}
        replies={item.replies}
        rows={item.rows}
        asked={asked}
        acted={acted}
        work={work}
        onRetry={onRetry}
        splits={splits}
      />
    )
  if (item.kind === 'ending') return <Ending thread={acted.thread} ended={item.ended} rows={item.rows} />
  if (item.kind === 'fresh' || item.kind === 'tidied' || item.kind === 'looks')
    return <Thin thread={acted.thread} line={item} />
  if (item.kind === 'act') {
    // a later landing of a plan is a line under its card, and nothing here
    if (item.acts.every((act) => acted.under.get(actKey(act)) === null)) return null
    return (
      <div className="flex flex-col gap-1">
        <Ordered acts={item.acts} acted={acted} said="Its own idea" work={null} time={clock(item.at)} />
      </div>
    )
  }
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="talk-pending">
      <Message from="user">
        <div className="flex min-w-0 flex-col gap-2">
          <AboutChips about={item.pending.about ?? []} />
          {item.pending.points ? <PointsThumb of={item.pending.points} onOpen={null} /> : null}
          <Words text={item.pending.text} plain />
          <PictureRow files={item.pending.files ?? []} />
        </div>
      </Message>
      <div className="flex flex-col items-end gap-1">
        <p className="text-right text-xs text-muted-foreground">{refused.get(item.pending.id) ?? 'Sending'}</p>
        {refused.has(item.pending.id) ? (
          <Button variant="ghost" size="sm" onClick={() => onDrop(item.pending.id)}>
            Drop it
          </Button>
        ) : null}
      </div>
    </div>
  )
}

/** A day's name; a talk rules it off. At a row's foot its margins give it the room it has above a row. */
function Day({ day, rule, foot }: { day: string | undefined; rule: boolean; foot?: boolean }) {
  if (day === undefined) return null
  const look = rule ? 'border-t pt-2' : 'text-center'
  return (
    <p
      // oxlint-disable-next-line basalt/app-spacing -- takes back the row's padding under a day at its foot; no basalt-ui gap
      className={cn(look, 'text-xs text-muted-foreground', foot && 'mt-3 -mb-3')}
      data-testid="talk-day"
    >
      {day}
    </p>
  )
}

/** The messages of a chat in their scroller; a day is named once, above the first message of it. */
export function Talk({
  items,
  work,
  acted,
  place,
  more,
  onPlace,
  refused,
  asked,
  linked,
  onRetry,
  onDrop,
  talk,
  documents,
  figure,
  newFrom,
  newLabel,
}: {
  /** the message the line of what is new stands over, and its words */
  newFrom?: string | undefined
  newLabel?: string | undefined
  /** what the chat measures, drawn after the newest of the talk */
  figure?: ReactNode
  /** the chat's documents, for the revision a comment's answer stands in */
  documents: ArtifactList['artifacts'] | undefined
  asked: ReadonlyMap<number, Asked>
  /** the item to go to, set anew for each go */
  linked: string | undefined
  /** the number of a talk; null for any other chat */
  talk: number | null
  items: readonly TalkItem[]
  work: ReadonlyMap<number, TurnWork>
  acted: Acted
  place: ConversationPlace | null
  /** older messages exist: the first one held may be in the middle of its day */
  more: boolean
  onPlace: (place: ConversationPlace | null) => void
  refused: ReadonlyMap<string, string>
  onRetry: () => void
  onDrop: (id: string) => void
}) {
  // A day stands at the foot of the row before its first message: an older page then only adds rows above. Put on the
  // message itself, it would appear over the line he reads when that page ends on the day before.
  const named = items.map((item) => format.date(item.at, 'day'))
  const days = new Map(
    items.map((item, index) => {
      const next = named[index + 1]
      const above = index === 0 && !more ? named[index] : undefined
      return [item.id, { above, below: next === named[index] ? undefined : next }]
    }),
  )
  const newest = items
    .flatMap((item) => (item.kind === 'message' ? item.replies : []))
    .findLast((reply) => reply.kind === 'answer')?.n
  const splits = talk === null ? null : { thread: talk, newest: newest ?? null }
  return (
    // the line of an empty chat lies over the scroller, which stays mounted: a first message arrives in it as new
    <div className="relative flex min-h-0 flex-1 flex-col">
      {items.length === 0 && !more ? (
        <div className="pointer-events-none absolute inset-0 flex flex-col">
          <div className="flex flex-1 items-center justify-center" data-testid="talk-empty">
            <EmptyState tier="line" cause="Nothing said yet" />
          </div>
          {figure ? <div className="pointer-events-auto relative z-1">{figure}</div> : null}
        </div>
      ) : null}
      <Conversation
        aria-label="Conversation"
        items={items}
        defaultPlace={place}
        {...(linked === undefined ? {} : { linkedId: linked })}
        {...(newFrom === undefined || newLabel === undefined ? {} : { newFrom, newLabel })}
        {...(newest === undefined ? {} : { answer: messageAnchor(newest) })}
        // history from another device or a fresh read moves nothing he reads
        isSend={(item) => item.kind === 'pending'}
        onPlaceChange={onPlace}
        className="min-h-0 flex-1"
      >
        {(item) => (
          <div className="flex min-w-0 flex-col gap-3">
            <Day day={days.get(item.id)?.above} rule={splits !== null} />
            <Item
              documents={documents}
              item={item}
              work={work}
              acted={acted}
              refused={refused}
              asked={asked}
              onRetry={onRetry}
              onDrop={onDrop}
              splits={splits}
            />
            <Day day={days.get(item.id)?.below} rule={splits !== null} foot />
            {item === items.at(-1) ? figure : null}
          </div>
        )}
      </Conversation>
    </div>
  )
}
