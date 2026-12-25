import { useFormat, useNow } from 'basalt-ui'
import { type ErrandList, type ErrandReply, type NeedItem, specHead } from '@software-factory/contract'
import { ArrowSquareOutIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useState } from 'react'
import { InfoHint } from '@/components/kit'
import { orNone } from '@/components/kit/or-none'
import { VerdictButton } from '@/components/verdict-button'
import { VERDICT_CONSEQUENCES } from '@/lib/artifact'
import { ControlHome } from 'basalt-ui/controls'
import { Facts, useSizeClass } from 'basalt-ui/page'
import { Alert } from 'basalt-ui/ui/alert'
import { Button, buttonVariants } from 'basalt-ui/ui/button'
import { Input } from 'basalt-ui/ui/input'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Textarea } from 'basalt-ui/ui/textarea'
import {
  ApiError,
  answerDecision,
  approveErrand,
  finishErrand,
  dismissSignal,
  postAnnotation,
  postVerdict,
  promoteSignal,
  turnBackErrand,
} from '@/lib/api'
import { originWord } from '@/lib/flow'
import {
  agoWords,
  ARTIFACT_KIND_LABEL,
  decisionParts,
  holdsWords,
  approveWords,
  doneWords,
  isApproval,
  alsoWaiting,
  NEED_LABEL,
  defaultLine,
  httpLink,
  issueNumber,
  projectOf,
  VERDICTS,
} from '@/lib/needs'
import { artifactPreview, plainExcerpt } from '@/lib/plain'
import { useArtifact } from '@/queries/detail'
import { useDecision, useErrands } from '@/queries/needs'
import { CardBodySkeleton } from '@/components/skeletons'
import { Command } from '@/components/needs/desk'
import { DecisionCase } from '@/components/needs/decision-case'
import { Labelled } from '@/components/needs/headings'
import { useSettle } from '@/lib/settle'
import { cn } from 'basalt-ui/core/cn'

type VerdictValue = (typeof VERDICTS)[number]['value']

/** What every body gets: the item, and what to say once the lead (or the factory) has the answer. */
export interface BodyProps {
  item: NeedItem
  /** the Issue's title where the Issue is known */
  issueTitle: string | null
  onSent: (message: string) => void
}

const SENT = 'Sent to the lead'
const ANSWERED = 'Already answered elsewhere'

const Prose = ({ children }: { children: ReactNode }) => (
  <p className="text-sm wrap-anywhere whitespace-pre-wrap">{children}</p>
)

const Problem = ({ words }: { words: string | null }) => (words ? <Alert tone="bad">{words}</Alert> : null)

/** The item's properties, each value under its label; a missing one reads "None". */
const Properties = ({ rows }: { rows: { label: string; value: ReactNode }[] }) => (
  <Facts layout="stacked" rows={rows.map(({ label, value }) => ({ label, value: orNone(value) }))} />
)

/** The one line that says what this kind of thing is, with the word's definition beside it. */
const Lead = ({
  hint,
  children,
}: {
  hint: 'comment ask' | 'decision' | 'errand' | 'gate' | 'quarantined signal' | 'long wait'
  children: ReactNode
}) => (
  <p className="flex items-center gap-0.5 text-sm text-muted-foreground">
    <span>{children}</span>
    <InfoHint word={hint} />
  </p>
)

const LINK = 'w-fit text-primary underline underline-offset-4'

/** The Issue link, or null so its property reads "None" (an element would always count as a value). */
const issueLink = (item: NeedItem, issueTitle: string | null): ReactNode =>
  item.issue ? (
    <Link to="/issues/$id" params={{ id: issueNumber(item.issue) }} className={LINK}>
      {issueTitle ?? 'Open Issue'}
    </Link>
  ) : null

const projectLink = (item: NeedItem): ReactNode =>
  item.repo === null ? (
    projectOf(item)
  ) : (
    <Link to="/projects/$name" params={{ name: item.repo }} className={LINK}>
      {item.repo}
    </Link>
  )

/** A time as "2 hours ago" with the absolute time on hover. */
const When = ({ item }: Pick<BodyProps, 'item'>) => {
  const f = useFormat()
  return (
    <time className="font-mono tabular-nums" dateTime={item.since} title={f.dateTime(new Date(item.since), 'long')}>
      {agoWords(item.ageMs)}
    </time>
  )
}

/** The until-time of a long wait, absolute and in the reader's locale. */
const Until = ({ iso }: { iso: string }) => {
  const f = useFormat()
  return (
    <time className="font-mono tabular-nums" dateTime={iso}>
      {f.dateTime(new Date(iso), 'long')}
    </time>
  )
}

/** What the screen (the Judge's look at an Errand or a quarantined signal) said about it. */
const ScreenNote = ({ note }: { note: string | null }) =>
  note ? (
    <Labelled label="What the screen said" hint="screen">
      <Prose>{note}</Prose>
    </Labelled>
  ) : null

/** What the last attempt at an Errand said: the run that failed (with its first and last lines) or the check that overruled a done. */
const LastTry = ({
  tried,
  run,
}: {
  tried: string | null
  run: ErrandList['errands'][number]['lastRun'] | undefined
}) =>
  tried ? (
    <Labelled label="Last try">
      <Prose>{tried}</Prose>
      {run && (run.head || run.tail) ? (
        <div className="rounded-md bg-muted">
          <ScrollArea aria-label="Output of the last run" className="max-h-64">
            <pre className="p-2 text-xs wrap-anywhere whitespace-pre-wrap">
              {run.tail ? `${run.head}\n…\n${run.tail}` : run.head}
            </pre>
          </ScrollArea>
        </div>
      ) : null}
    </Labelled>
  ) : null

function DecisionBody({ item, issueTitle, onSent }: BodyProps) {
  const { data } = useDecision(item.id)
  const settle = useSettle<{ answer: string; note: string }>({
    send: ({ answer, note }) => answerDecision(item.id, answer, note),
    keys: [['needs'], ['decision', item.id]],
    onSent: () => onSent(SENT),
    onConflict: () => onSent(ANSWERED),
  })
  const spec = useArtifact(data?.spec ?? '', undefined, Boolean(data?.spec))
  const now = useNow(30_000)
  if (!data) return <CardBodySkeleton />
  const open = data.status === 'open'
  const narration = decisionParts(projectOf(item), issueTitle)
  const { holds, wentAhead } = holdsWords(item)
  const behind = [
    holds ?? 'Nothing else waits on this answer.',
    wentAhead,
    data.noAnswer.default && data.defaultAt
      ? defaultLine(data.noAnswer.consequence, data.defaultAt, now)
      : `With no answer: ${data.noAnswer.consequence}`,
  ].filter((line): line is string => line !== null)
  return (
    <div className="grid gap-5">
      <div className="grid gap-1">
        <Lead hint="decision">
          {narration.before}
          {narration.issue && item.issue ? (
            <Link to="/issues/$id" params={{ id: issueNumber(item.issue) }} className={LINK}>
              {narration.issue}
            </Link>
          ) : null}
          {narration.after}
        </Lead>
        {item.judge ? (
          <>
            <p className="flex items-center gap-0.5 text-sm text-muted-foreground">
              <span>The Judge looked at this first and passed it on</span>
              <InfoHint word="judge" />
            </p>
            <Prose>{item.judge}</Prose>
          </>
        ) : null}
        {item.artifact ? (
          <p className="text-sm text-muted-foreground">Raised about its artifact under review.</p>
        ) : null}
      </div>
      <DecisionCase
        data={data}
        open={open}
        disabled={settle.disabled}
        error={settle.error}
        now={now}
        spec={spec.data ? specHead(spec.data.content) : null}
        behind={behind}
        onAnswer={(answer, note) => settle.send({ answer, note })}
      />
      {open ? null : <p className="text-sm text-muted-foreground">{ANSWERED}</p>}
    </div>
  )
}

function ReviewBody({ item, onSent }: BodyProps) {
  // the revision the card opened on: what it shows, and what a verdict or comment speaks of, not what a refresh swapped in
  const [read, setRead] = useState<number>()
  const latest = useArtifact(item.id, undefined, true, true)
  const pinned = useArtifact(item.id, read, read !== undefined)
  const data = pinned.data ?? latest.data
  // pin only from a settled read: a copy kept from an earlier visit may trail the newer revision still on its way
  if (data && latest.isSuccess && latest.isFetchedAfterMount && !latest.isFetching && read === undefined)
    setRead(data.revision)
  const [note, setNote] = useState('')
  const [quote, setQuote] = useState('')
  const [comment, setComment] = useState('')
  const [commented, setCommented] = useState(false)
  const client = useQueryClient()
  /** A stale revision's refusal keeps its words on the card and moves the card on to the newer one. */
  const onRead = async <T,>(write: (revision: number) => Promise<T>): Promise<T> => {
    if (read === undefined) throw new Error('the artifact is not loaded yet')
    try {
      return await write(read)
    } catch (error) {
      if (error instanceof ApiError && error.detail?.includes('is not the latest')) {
        await client.invalidateQueries({ queryKey: ['artifact', item.id] })
        setRead(undefined)
      }
      throw error
    }
  }
  const keys = [['needs'], ['artifact', item.id]]
  const verdict = useSettle<VerdictValue>({
    send: (value) =>
      onRead((revision) =>
        postVerdict(item.id, { verdict: value, revision, ...(note.trim() ? { note: note.trim() } : {}) }),
      ),
    keys,
    onSent: () => onSent(SENT),
    onConflict: () => onSent(ANSWERED),
  })
  const annotate = useSettle<void>({
    send: () =>
      onRead((revision) => postAnnotation(item.id, { revision, quote: quote.trim(), comment: comment.trim() })),
    keys: [['artifact', item.id]],
    onSent: () => {
      setQuote('')
      setComment('')
      setCommented(true)
    },
  })
  if (!data) return <CardBodySkeleton />
  const remarks = [...data.annotations, ...data.unanchored]
  const preview = artifactPreview(data.artifact.format, data.content)
  return (
    <div className="grid gap-4">
      <div className="grid gap-2">
        <div className="grid gap-1">
          <span className="text-sm font-medium text-muted-foreground">
            {ARTIFACT_KIND_LABEL[data.artifact.kind] ?? data.artifact.kind}
          </span>
          <p className="font-heading text-base font-semibold">{data.artifact.title}</p>
        </div>
        <Link
          to="/artifacts/$id"
          params={{ id: data.artifact.id }}
          className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'justify-self-start')}
        >
          Open the full page
          <ArrowSquareOutIcon aria-hidden="true" data-icon="inline-end" />
        </Link>
      </div>
      {preview ? <p className="max-w-xl text-sm text-muted-foreground">{preview}</p> : null}
      {remarks.length > 0 ? (
        <Labelled label="Comments">
          <ul className="grid gap-2">
            {remarks.map((remark) => (
              <li key={remark.id} className="rounded-lg border px-3 py-2 text-sm">
                <p className="text-muted-foreground">
                  {remark.author === 'owner' ? 'You' : 'Lead'} on "{remark.quote}"
                </p>
                <p className="wrap-anywhere whitespace-pre-wrap">{remark.comment}</p>
              </li>
            ))}
          </ul>
        </Labelled>
      ) : null}
      <Labelled label="Your verdict">
        <Textarea
          aria-label="Note for the verdict"
          placeholder="A note for the lead (needed for Changes)"
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
        <div className="@container pt-1">
          <div className="grid gap-x-3 gap-y-2 @regular:grid-cols-3 @wide:grid-cols-6">
            {VERDICTS.map((entry) => (
              <div key={entry.value} className="flex flex-col gap-1">
                <VerdictButton
                  id={`needs-verdict-${item.id}-${entry.value}`}
                  consequence={VERDICT_CONSEQUENCES[entry.value]}
                  variant={entry.value === 'looks_good' ? 'primary' : 'secondary'}
                  disabled={verdict.disabled || read === undefined || (entry.needsNote && !note.trim())}
                  onClick={() => verdict.send(entry.value)}
                >
                  {entry.label}
                </VerdictButton>
              </div>
            ))}
          </div>
        </div>
        <Problem words={verdict.error} />
      </Labelled>
      <Labelled label="Comment on a passage">
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            setCommented(false)
            annotate.send()
          }}
        >
          <ControlHome home="command">
            <Input
              aria-label="Passage"
              placeholder="Passage (copy the words you mean)"
              value={quote}
              onChange={(event) => setQuote(event.target.value)}
            />
          </ControlHome>
          <Textarea
            aria-label="Comment"
            placeholder="Comment"
            value={comment}
            onChange={(event) => setComment(event.target.value)}
          />
          <div className="flex items-center gap-3">
            <Button
              type="submit"
              variant="primary"
              disabled={annotate.disabled || read === undefined || !quote.trim() || !comment.trim()}
            >
              Add comment
            </Button>
            {commented ? <output className="text-sm text-muted-foreground">Comment saved</output> : null}
          </div>
          <Problem words={annotate.error} />
        </form>
      </Labelled>
    </div>
  )
}

function ErrandBody({ item, issueTitle, onSent }: BodyProps) {
  const { data } = useErrands()
  const [note, setNote] = useState('')
  const settle = useSettle<void, ErrandReply>({
    send: () => finishErrand(item.id, note.trim()),
    keys: [['needs'], ['errands']],
    onSent: (reply) => onSent(reply.errand.doneAt === null ? doneWords(reply) : SENT),
    onConflict: () => onSent(ANSWERED),
  })
  const answer = useSettle<void, ErrandReply>({
    send: () => finishErrand(item.id, note.trim(), 'answered'),
    keys: [['needs'], ['errands']],
    onSent: () => onSent('Answered: the lead hears your words'),
    onConflict: () => onSent(ANSWERED),
  })
  const turnBack = useSettle<void, ErrandReply>({
    send: () => turnBackErrand(item.id, note.trim()),
    keys: [['needs'], ['errands']],
    onSent: () => onSent('Turned back: the lead hears your note'),
    onConflict: () => onSent(ANSWERED),
  })
  const approve = useSettle<void>({
    send: () => approveErrand(item.id),
    keys: [['needs'], ['errands']],
    onSent: () => onSent(approveWords),
    onConflict: () => onSent(ANSWERED),
  })
  const approval = isApproval(item)
  const busy = settle.disabled || answer.disabled || turnBack.disabled || approve.disabled
  const noNote = note.trim() === ''
  const errand = data?.errands.find((entry) => entry.id === item.id)
  return (
    <div className="grid gap-4">
      <Lead hint="errand">
        {approval
          ? 'Only your yes is missing: its command runs on the mini when you approve. The lead waits.'
          : 'Something only your hands can do - a device, a portal, a physical step. The lead cannot do it and waits.'}
      </Lead>
      <Prose>{errand?.summary ?? item.title}</Prose>
      {errand?.detail ? (
        <Labelled label="Detail">
          <Prose>{errand.detail}</Prose>
        </Labelled>
      ) : null}
      <Properties
        rows={[
          { label: 'Issue', value: issueLink(item, issueTitle) },
          { label: 'Project', value: projectLink(item) },
          { label: 'Raised', value: <When item={item} /> },
          { label: 'Needs', value: item.need ? NEED_LABEL[item.need] : null },
          {
            label: 'Also awaited by',
            value: item.joined > 0 ? alsoWaiting(item) : null,
          },
        ]}
      />
      {approval && item.command ? <Command command={item.command} /> : null}
      {item.screenWait ? <p className="text-sm text-muted-foreground">{item.screenWait}</p> : null}
      <LastTry tried={item.tried} run={errand?.lastRun} />
      <ScreenNote note={item.judge} />
      {/* Enter in the Note sends nothing: the same field serves Done, Answer and Turn back */}
      <form className="grid gap-2" onSubmit={(event) => event.preventDefault()}>
        <ControlHome home="command">
          <Input
            aria-label="Note"
            placeholder="A note for the lead (needed to answer or turn back)"
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </ControlHome>
        {approval ? (
          <div>
            <Button type="button" variant="primary" disabled={busy} onClick={() => approve.send()}>
              Approve
            </Button>
          </div>
        ) : null}
        <div className="@container">
          <div className="grid gap-x-3 gap-y-2 @regular:grid-cols-3">
            <ErrandChoice
              id={`needs-done-${item.id}`}
              tells="You did it. The lead goes on, with your note if you wrote one."
            >
              <Button
                type="button"
                variant={approval ? 'secondary' : 'primary'}
                aria-describedby={`needs-done-${item.id}`}
                disabled={busy}
                onClick={() => settle.send()}
              >
                Done
              </Button>
            </ErrandChoice>
            <ErrandChoice
              id={`needs-answer-${item.id}`}
              tells="The lead gets your note as your answer. The step is not done."
            >
              <Button
                type="button"
                variant="secondary"
                aria-describedby={`needs-answer-${item.id}`}
                disabled={busy || noNote}
                onClick={() => answer.send()}
              >
                Answer
              </Button>
            </ErrandChoice>
            <ErrandChoice id={`needs-back-${item.id}`} tells="No, or do it yourself. The lead gets your note.">
              <Button
                type="button"
                variant="ghost"
                aria-describedby={`needs-back-${item.id}`}
                disabled={busy || noNote}
                onClick={() => turnBack.send()}
              >
                Turn back
              </Button>
            </ErrandChoice>
          </div>
        </div>
      </form>
      <Problem words={settle.error ?? answer.error ?? turnBack.error ?? approve.error} />
    </div>
  )
}

/** One way to close an Errand: its button, and under it what it tells the lead. */
function ErrandChoice({ id, tells, children }: { id: string; tells: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-1">
      {children}
      <p id={id} className="text-xs text-muted-foreground">
        {tells}
      </p>
    </div>
  )
}

function QuarantinedSignalBody({ item, issueTitle, onSent }: BodyProps) {
  const { unrouted } = item
  const [repo, setRepo] = useState(unrouted?.proposal ?? '')
  const settle = useSettle<void>({
    send: () => promoteSignal(item.id, item.repo ?? repo.trim()),
    keys: [['needs']],
    onSent: () => onSent(unrouted ? `Routed to ${repo.trim()}: the alert is filed there` : 'Promoted: it is work now'),
    onConflict: () => onSent(ANSWERED),
  })
  const [reason, setReason] = useState('')
  const dismissal = useSettle<void>({
    send: () => dismissSignal(item.id, reason.trim()),
    keys: [['needs']],
    onSent: () => onSent('Dismissed: it stays on record'),
    onConflict: () => onSent(ANSWERED),
  })
  const needsRepo = item.repo === null
  const link = httpLink(item.sourceLink)
  return (
    <div className="grid gap-4">
      {unrouted ? (
        <>
          <Lead hint="quarantined signal">An alert is firing and no repo is assigned to hear it</Lead>
          <Prose>
            {`"${plainExcerpt(item.title.replace(/^[^:]*:\s*/, ''))}" from ${unrouted.source} reached no repo, because none is assigned to the monitor "${unrouted.monitor}". `}
            {unrouted.proposal
              ? `The screen suggests ${unrouted.proposal}. Routing it there files the alert in that repo and sends the monitor's next alerts there too.`
              : 'Name the repo it belongs to: the monitor gets that route and the alert is filed there.'}
          </Prose>
        </>
      ) : (
        <>
          <Lead hint="quarantined signal">Outside text the factory did not trust enough to turn into work</Lead>
          <Prose>{plainExcerpt(item.summary)}</Prose>
        </>
      )}
      <Properties
        rows={[
          { label: 'Source', value: sourceWords(item) },
          {
            label: 'Link to the source',
            value: link ? (
              <a href={link} target="_blank" rel="noopener noreferrer" className={LINK}>
                Open the source
              </a>
            ) : null,
          },
          { label: 'Project', value: projectLink(item) },
          { label: 'Received', value: <When item={item} /> },
          { label: 'Issue', value: issueLink(item, issueTitle) },
        ]}
      />
      <ScreenNote note={item.judge} />
      <form
        className="grid gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          settle.send()
        }}
      >
        {needsRepo ? (
          <ControlHome home="command">
            <Input
              aria-label="Repo"
              placeholder="Which repo is this for?"
              value={repo}
              onChange={(event) => setRepo(event.target.value)}
            />
          </ControlHome>
        ) : null}
        <div>
          <Button type="submit" variant="primary" disabled={settle.disabled || (needsRepo && !repo.trim())}>
            {unrouted
              ? repo.trim()
                ? `Route to ${repo.trim()} and file the alert`
                : 'Route and file the alert'
              : 'Promote'}
          </Button>
        </div>
      </form>
      <Problem words={settle.error} />
      <form
        className="grid gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          dismissal.send()
        }}
      >
        <ControlHome home="command">
          <Input
            aria-label="Reason"
            placeholder="Why turn it away?"
            maxLength={500}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </ControlHome>
        <div>
          <Button type="submit" variant="ghost" disabled={dismissal.disabled || !reason.trim()}>
            Dismiss
          </Button>
        </div>
      </form>
      <Problem words={dismissal.error} />
    </div>
  )
}

function LongWaitBody({ item, issueTitle }: BodyProps) {
  const { wait } = item
  return (
    <div className="grid gap-4">
      <Lead hint="long wait">Nothing for you to answer: this only shows the stall</Lead>
      <Properties
        rows={[
          { label: 'Issue', value: issueLink(item, issueTitle) },
          { label: 'Deferred until', value: wait ? <Until iso={wait.until} /> : null },
          {
            label: 'Pending behind it',
            value: wait ? `${wait.held} open Issue${wait.held === 1 ? '' : 's'} wait behind it` : null,
          },
          { label: 'Pending since', value: <When item={item} /> },
        ]}
      />
    </div>
  )
}

/** A Report that asks for his comments: opening the page, where comments are made, is what clears the line. */
function CommentBody({ item, issueTitle }: BodyProps) {
  const { data } = useArtifact(item.id)
  if (!data) return <CardBodySkeleton />
  const preview = artifactPreview(data.artifact.format, data.content)
  return (
    <div className="grid gap-4">
      <Lead hint="comment ask">Nothing waits on you: comment on the page if you disagree</Lead>
      {preview ? <p className="max-w-xl text-sm text-muted-foreground">{preview}</p> : null}
      {/* the full page, never a peek: only the page is his read mark, which ends the ask */}
      <Link
        to="/artifacts/$id"
        params={{ id: item.id }}
        data-peek="off"
        className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'justify-self-start')}
      >
        Open the full page
        <ArrowSquareOutIcon aria-hidden="true" data-icon="inline-end" />
      </Link>
      <Properties
        rows={[
          { label: 'Issue', value: issueLink(item, issueTitle) },
          { label: 'Defaults from', value: item.defaultAt ? <Until iso={item.defaultAt} /> : null },
          { label: 'Open since', value: <When item={item} /> },
        ]}
      />
    </div>
  )
}

/** An owner gate: its question, what each answer does and the command that gives it, and what is taken without him. The Console cannot answer. */
function GateBody({ item, issueTitle }: BodyProps) {
  const fallback = item.gate?.default ?? null
  const answers = item.gate?.answers ?? []
  // the phone's sheet head cuts the title to one line
  const sheet = useSizeClass() === 'compact'
  return (
    <div className="grid gap-4">
      {/* the title says the question already; one cut for length is repeated whole */}
      <Lead hint="gate">
        {item.gate && (sheet || item.gate.question !== item.title) ? item.gate.question : 'Answered from the terminal'}
      </Lead>
      <Properties
        rows={[
          { label: 'Issue', value: issueLink(item, issueTitle) },
          { label: 'Default', value: fallback },
          { label: 'Taken on', value: item.defaultAt ? <Until iso={item.defaultAt} /> : null },
          {
            label: 'Pending behind it',
            value: `${item.holds.issues.length} Issues, ${item.holds.rows} plan rows`,
          },
          { label: 'Open since', value: <When item={item} /> },
        ]}
      />
      {answers.length === 0 ? null : (
        <ul className="grid gap-3">
          {answers.map(({ answer, does, command }) => (
            <li key={answer} className="grid gap-1">
              <Prose>
                <span className="font-medium">{answer}</span>
                {answer === fallback ? ' (default)' : ''}: {does}
              </Prose>
              <Command command={command} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** "an uptime check, Infrastructure": the source in a person's word and the origin as Flow words it. */
function sourceWords(item: NeedItem): string {
  const origin = item.origin ? originWord(item.origin) : null
  if (!item.source) return origin ?? 'Unknown'
  if (!origin || origin.toLowerCase() === item.source.toLowerCase()) return item.source
  return `${item.source}, ${origin}`
}

export function BodyOf(props: BodyProps) {
  switch (props.item.kind) {
    case 'decision':
      return <DecisionBody {...props} />
    case 'review':
      return <ReviewBody {...props} />
    case 'comment':
      return <CommentBody {...props} />
    case 'gate':
      return <GateBody {...props} />
    case 'errand':
      return <ErrandBody {...props} />
    case 'held_signal':
      return <QuarantinedSignalBody {...props} />
    case 'long_wait':
      return <LongWaitBody {...props} />
  }
}
