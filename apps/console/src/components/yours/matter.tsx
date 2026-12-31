import { Loading } from '@/components/loading'
import type { ErrandList, Matter, NeedItem } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { useFormat, useNow } from 'basalt-ui'
import { cn, vars } from 'basalt-ui/core/cn'
import { Facts, Heading, usePhone } from 'basalt-ui/page'
import { buttonVariants } from 'basalt-ui/ui/button'
import { useState } from 'react'
import { ExhibitFigure } from './exhibit'
import { ChatReply, SignalReply } from './reply-other.tsx'
import { Fold } from '@/components/kit'
import { useFillHeight } from '@/lib/fill-height'
import { checkLine, effortWords, saidByHim, whenWords } from '@/lib/yours'
import { useDecision, useErrands, useNeeds } from '@/queries/needs'
import { Reply } from './reply.tsx'
import { RunCommand } from './run.tsx'
import { Steps } from './steps.tsx'

/**
 * One matter: what to do, why him, what happens if he leaves it, the steps and the reply. A field nobody filled is left
 * out, and every word here is one a person reads (the read took the machine's out); the old text stands closed below.
 */
export function MatterView({
  matter,
  items,
  foot = false,
  sitting = false,
  onDone,
}: {
  matter: Matter
  /** the items behind the matter, for what only they carry: the documents, the gate's answers and the whole text */
  items: readonly NeedItem[]
  /** in the panel: the reply stands at its foot */
  foot?: boolean
  /** shown alone in the sitting, which runs the matter's check itself */
  sitting?: boolean
  onDone: () => void
}) {
  const f = useFormat()
  // no command runs from a phone
  const phone = usePhone()
  const chat = matter.kind === 'chat'
  const { data } = useErrands()
  // the reply is drawn from the matter's items, a second read: its place is held until they are here
  const needs = useNeeds()
  // only until the reply was first drawn: a later refetch must not unmount one he is using
  const missing = !chat && items.length === 0 && !needs.isError && (needs.data === undefined || needs.isFetching)
  const [drawn, setDrawn] = useState(false)
  if (!missing && !drawn) setDrawn(true)
  const awaited = missing && !drawn
  const unread = !chat && items.length === 0 && !awaited && needs.isError
  const [printed, setPrinted] = useState('')
  const [fill, height] = useFillHeight(foot)
  const effort = effortWords(matter)
  const now = useNow(60_000)
  const when = (iso: string) => whenWords(new Date(iso), new Date(now), f)
  const documents = items.filter((item) => item.kind === 'review' || item.kind === 'comment')
  const check = checkLine(matter.checks, sitting)
  // the MacBook's command, never an approval's, which Approve runs
  const runId =
    phone || matter.group !== 'macbook' || matter.command === null
      ? undefined
      : items.find((item) => item.kind === 'errand' && item.command === matter.command)?.id
  const reply = awaited ? (
    <div data-testid="reply-loading">
      <Loading height={84} />
    </div>
  ) : unread ? (
    <p className="text-sm text-muted-foreground">Your answers could not be read.</p>
  ) : chat ? (
    <ChatReply key={matter.id} matter={matter} onDone={onDone} />
  ) : matter.kind === 'held_signal' && items[0] !== undefined ? (
    <SignalReply key={matter.id} matter={matter} item={items[0]} onDone={onDone} />
  ) : (
    <Reply
      key={matter.id}
      matter={matter}
      items={items}
      phone={foot && matter.question === undefined}
      runs={runId !== undefined}
      alone={sitting}
      onDone={onDone}
      onSeen={setPrinted}
    />
  )
  // a question stands in its card, which says the matter and what happens without an answer
  const asks = matter.question !== undefined || matter.chatAsk !== undefined
  const facts = [
    ...(matter.whyYou === null ? [] : [{ label: 'Why you', value: matter.whyYou }]),
    ...(asks || (matter.ifYouLeave === null && matter.endsAt === null)
      ? []
      : [
          {
            label: 'If you leave it',
            value: [matter.ifYouLeave ?? matter.atEnd, matter.endsAt === null ? null : `Ends ${when(matter.endsAt)}`]
              .filter((part) => part !== null)
              .join(' '),
          },
        ]),
    ...(asks ? [] : [{ label: 'Asked', value: when(matter.asked) }]),
  ]
  const signal = matter.kind === 'held_signal' ? items[0] : undefined
  return (
    <article
      ref={fill}
      style={height === null ? undefined : vars({ '--fill': `${height}px` })}
      aria-label={matter.act}
      // on a phone the column fills the screen under the page's head, so the reply stands at its foot
      className={cn('max-w-3xl min-w-0 gap-4', foot ? 'flex min-h-(--fill) flex-col' : 'grid')}
      data-testid="matter"
    >
      <div className="grid gap-1">
        {asks ? null : (
          <Heading level={2} size="headline" className="wrap-anywhere">
            {matter.act}
          </Heading>
        )}
        {effort.time === null && effort.rest === '' ? null : (
          <p className="flex flex-wrap gap-x-3 text-sm">
            {effort.time === null ? null : <span className="font-medium">{effort.time}</span>}
            {effort.rest === '' ? null : <span className="text-muted-foreground">{effort.rest}</span>}
          </p>
        )}
      </div>
      {/* narrow enough for one column of facts at every width */}
      {facts.length === 0 ? null : (
        <div className="max-w-md">
          <Facts rows={facts} />
        </div>
      )}
      {matter.text === undefined || matter.chatAsk ? null : matter.kind === 'held_signal' ? (
        <p className="rounded-md bg-muted/40 p-3 wrap-anywhere">{matter.text}</p>
      ) : (
        <p className="text-sm text-muted-foreground">Asked in {matter.text}</p>
      )}
      {signal === undefined ? null : <SignalSource item={signal} />}
      {matter.kind === 'decision' ? <Exhibit id={matter.id} /> : null}
      {documents.map((item) => (
        <Link
          key={item.id}
          to="/artifacts/$id"
          params={{ id: item.id }}
          data-peek="off"
          className={cn(buttonVariants({ variant: 'primary' }), 'justify-self-start')}
        >
          Open the page
        </Link>
      ))}
      <Steps
        steps={matter.steps}
        command={matter.command}
        phone={phone}
        shown={sitting && runId !== undefined}
        run={runId === undefined ? null : <RunCommand key={runId} errandId={runId} />}
      />
      {matter.stepsWritten ? (
        <p className="text-sm text-muted-foreground">The factory wrote these steps for you.</p>
      ) : null}
      {check === null ? null : <p className="text-sm text-muted-foreground">{check}</p>}
      {matter.said.length === 0 ? null : (
        <ul className="grid gap-1 text-sm text-muted-foreground">
          {matter.said.map((line) => (
            <li key={`${line.at} ${line.words}`} className="wrap-anywhere">
              {saidByHim(line.who) ? `You: ${line.words}, ${f.date(new Date(line.at), 'long')}.` : line.words}
            </li>
          ))}
        </ul>
      )}
      {/* a question's card stands where it is read, any other reply at the foot */}
      {foot && !asks ? null : reply}
      {chat ? null : (
        <Fold title="The whole text" quiet>
          <div className="grid gap-2 pt-2 text-sm wrap-anywhere whitespace-pre-wrap">
            {items.map((item) => (
              <WholeText key={item.id} item={item} errands={data?.errands ?? []} />
            ))}
            {printed === '' ? null : <p>{`The check printed: ${printed}`}</p>}
          </div>
        </Fold>
      )}
      {foot && !asks ? reply : null}
    </article>
  )
}

/** Where a held signal came from, and what the screen noted. */
function SignalSource({ item }: { item: NeedItem }) {
  const link = item.sourceLink !== null && /^https?:\/\//.test(item.sourceLink) ? item.sourceLink : null
  return (
    <p className="flex flex-wrap gap-x-3 text-sm text-muted-foreground">
      <span>{`From ${item.source}`}</span>
      {item.judge === null ? null : <span className="wrap-anywhere">{item.judge}</span>}
      {link === null ? null : (
        <a href={link} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
          Open the source
        </a>
      )}
    </p>
  )
}

/** The picture of a Decision's change, where its lead drew one. */
function Exhibit({ id }: { id: string }) {
  const { data } = useDecision(id)
  return data?.exhibit ? <ExhibitFigure exhibit={data.exhibit} /> : null
}

/** Everything the factory holds about one item, as it was written: the machine's words too. */
function WholeText({ item, errands }: { item: NeedItem; errands: ErrandList['errands'] }) {
  const errand = errands.find((entry) => entry.id === item.id)
  const run = errand?.lastRun
  const lines = [
    errand?.summary ?? item.title,
    errand?.detail ?? item.summary,
    item.judge,
    item.card?.whyHim,
    item.card?.ifHeLeavesIt,
    item.card?.steps?.map((step, index) => `${index + 1}. ${step}`).join('\n'),
    ...(item.exchange ?? []).map((line) => line.words),
    item.tried,
    item.screenWait,
    item.command,
    ...(item.gate?.answers ?? []).map(({ answer, does }) => `${answer}: ${does}`),
    run ? [run.head, run.tail].filter(Boolean).join('\n') : null,
  ]
  return (
    <div className="grid gap-2">
      {[...new Set(lines)].map((line) => (line ? <p key={line}>{line}</p> : null))}
      {item.kind === 'decision' ? <OptionWords id={item.id} /> : null}
    </div>
  )
}

/** A Decision's options as written: the buttons show only the plain ones of their words. */
function OptionWords({ id }: { id: string }) {
  const { data } = useDecision(id)
  return data?.options.map((option) => <p key={option.label}>{`${option.label}: ${option.leadsTo ?? option.cost}`}</p>)
}
