import type { PlanChoice, PlanSaid, PlanWordsModel } from '@software-factory/contract'
import { ArrowUUpLeftIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { DividedItem, DividedList, Heading, QueryState } from 'basalt-ui/page'
import { Button, Pressable } from 'basalt-ui/ui/button'
import { useState, type ReactNode } from 'react'
import { openPeek } from '@/lib/peek'
import { usePlanWords } from '@/queries/plans'

/** The lines of a list at rest. */
const SHOWN = 5

/** What the chat does for the lines: ask to undo a choice and go to a message of his. */
export interface PlanWordsActs {
  thread: number
  /** the ids of the messages this device still has to send */
  sending: ReadonlySet<string>
  onUndo: (plan: string, undo: PlanChoice['undo']) => void
  onGoTo: (n: number) => void
}

function Lines<T>({
  title,
  id,
  lines,
  hidden,
  keyOf,
  children,
}: {
  title: string
  id: string
  lines: readonly T[]
  /** older ones the read left out */
  hidden: number
  keyOf: (line: T) => string
  children: (line: T) => ReactNode
}) {
  const [all, setAll] = useState(false)
  const more = lines.length - SHOWN
  if (lines.length === 0) return null
  return (
    <section className="flex min-w-0 flex-col gap-1" data-testid={id} data-shot={id}>
      <div className="px-2">
        <Heading level={3}>{title}</Heading>
      </div>
      <DividedList label={title}>
        {(all ? lines : lines.slice(0, SHOWN)).map((line) => (
          <DividedItem key={keyOf(line)} className="flex min-h-12 min-w-0 items-center gap-2">
            {children(line)}
          </DividedItem>
        ))}
      </DividedList>
      {more > 0 ? (
        <Button variant="ghost" size="sm" className="self-start" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `${more + hidden} more`}
        </Button>
      ) : null}
      {all && hidden > 0 ? (
        <p className="px-2 text-sm text-muted-foreground">{hidden} older ones are not listed</p>
      ) : null}
    </section>
  )
}

const WORDS = 'min-w-0 flex-1 text-sm wrap-anywhere'

function Said({ said, acts }: { said: PlanSaid; acts: PlanWordsActs }) {
  const { message } = said
  if (message === null) return <p className={`${WORDS} px-2`}>{said.words}</p>
  if (message.thread !== acts.thread)
    return (
      <Link
        to="/chats/$id"
        params={{ id: String(message.thread) }}
        className={`${WORDS} px-2 underline-offset-2 hover:underline`}
      >
        {said.words}
      </Link>
    )
  return (
    <Pressable
      size="row"
      className="min-w-0 flex-1 justify-start rounded-ctrl text-left"
      onClick={() => acts.onGoTo(message.n)}
    >
      <span className={WORDS}>{said.words}</span>
    </Pressable>
  )
}

function Choice({ choice, plan, acts }: { choice: PlanChoice; plan: string; acts: PlanWordsActs }) {
  const { issue, takenBackIn, undo } = choice
  const number = issue?.replace('issue_', '')
  const back = takenBackIn?.replace('issue_', '')
  return (
    <>
      {number ? (
        <Pressable
          size="row"
          className="min-w-0 flex-1 justify-start rounded-ctrl text-left"
          onClick={() => openPeek({ kind: 'issue', id: number })}
        >
          <span className={WORDS}>{choice.choice}</span>
        </Pressable>
      ) : (
        <p className={`${WORDS} px-2`}>{choice.choice}</p>
      )}
      {back ? (
        <Button variant="ghost" size="sm" className="shrink-0" onClick={() => openPeek({ kind: 'issue', id: back })}>
          Taken back in Issue {back}
        </Button>
      ) : choice.asked || acts.sending.has(undo.id) ? (
        <span className="shrink-0 text-sm text-muted-foreground">Asked to undo</span>
      ) : (
        <Button variant="ghost" size="sm" className="shrink-0" onClick={() => acts.onUndo(plan, undo)}>
          <ArrowUUpLeftIcon />
          Undo
        </Button>
      )}
    </>
  )
}

function Words({ words, plan, acts }: { words: PlanWordsModel; plan: string; acts: PlanWordsActs }) {
  return (
    <div className="@container min-w-0 pt-3">
      <div className="grid min-w-0 grid-cols-1 items-start gap-6 @wide:grid-cols-2">
        <Lines
          title="You said"
          id="plan-said"
          lines={words.said}
          hidden={words.saidHidden}
          keyOf={(said) => `${said.date}:${said.words}`}
        >
          {(said) => <Said said={said} acts={acts} />}
        </Lines>
        <Lines
          title="Decided for you"
          id="plan-decided"
          lines={words.decided}
          hidden={words.decidedHidden}
          keyOf={(choice) => choice.undo.id}
        >
          {(choice) => <Choice choice={choice} plan={plan} acts={acts} />}
        </Lines>
      </div>
    </div>
  )
}

/** What he said and what was decided for him, under one plan; a plan with neither draws nothing. */
export function PlanWords({ plan, acts }: { plan: string; acts: PlanWordsActs }) {
  const query = usePlanWords(plan)
  if (query.data) return <Words words={query.data} plan={plan} acts={acts} />
  return query.error ? (
    <QueryState
      label="what was decided"
      phase={{ tag: 'error', message: query.error.message, retry: () => void query.refetch() }}
    />
  ) : null
}
