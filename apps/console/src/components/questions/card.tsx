import { plainText, type Question } from '@software-factory/contract'
import { useQueryClient } from '@tanstack/react-query'
import { useRouterState } from '@tanstack/react-router'
import { useFormat, useNow } from 'basalt-ui'
import { QuestionCard, type QuestionCardProps } from 'basalt-ui/ai'
import { useSizeClass } from 'basalt-ui/page'
import { Alert } from 'basalt-ui/ui/alert'
import { Button } from 'basalt-ui/ui/button'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { useState, type ReactNode } from 'react'
import { useAnswer } from '@/components/yours/answer'
import { chatQuestionKey, keepQuestionDraft, questionDrafts } from '@/lib/outbox'
import { cutAtWord } from '@/lib/plain'
import { type QuestionAsk, questionParts } from '@/lib/talk'
import { laterTimes, whenWords, yoursOpen } from '@/lib/yours'

export type Step = QuestionCardProps['step']

/** The card's own words, kept on this device while it is unmounted and across a reload. Read when the card mounts. */
const keptWords = (key: string) => ({
  defaultOwnText: questionDrafts.get()[key] ?? '',
  onDraftChange: (words: string) => keepQuestionDraft(key, words),
})

/**
 * The words of a question's card, the same wherever it stands: who asks, the one matter, each answer with what it leads
 * to, the proposed one marked, and what happens without an answer.
 */
function useQuestionWords(question: Question) {
  const f = useFormat()
  const now = useNow(60_000)
  const { change, matter, answers, proposed, otherwise, defaultAt } = question
  const until = defaultAt === null ? '' : ` (${whenWords(new Date(defaultAt), new Date(now), f)})`
  return {
    who: `${change} asks`,
    matterId: question.id,
    question: matter,
    answers: answers.map(({ answer, means }) => {
      const leads = plainText(means) ?? ''
      return { value: answer, label: leads === '' ? answer : `${answer}: ${leads}` }
    }),
    proposed: (proposed === null ? undefined : answers[proposed]?.answer) ?? '',
    unanswered: otherwise === '' ? undefined : `No answer: ${otherwise}${until}`,
  }
}

/**
 * A question of an agent, answered where it stands: the answer goes straight to that agent, and "Not now" puts the
 * matter off until tomorrow morning.
 */
export function AgentAsked({ question, step, onDone }: { question: Question; step?: Step; onDone?: () => void }) {
  const client = useQueryClient()
  const words = useQuestionWords(question)
  const act = useAnswer(question.id, {
    onDone: () => {
      void client.invalidateQueries({ queryKey: ['issue'] })
      onDone?.()
    },
  })
  return (
    <div className="grid min-w-0 gap-1" data-testid="question-card">
      <QuestionCard
        {...words}
        {...keptWords(question.id)}
        step={step}
        onAnswer={(answer) => {
          if (act.pending) return
          const said = 'value' in answer ? answer.value : answer.text
          // an owner gate's card stands beside a Decision's; its id says which it is
          const type = question.id.startsWith('gate_') ? 'gate' : 'decision'
          act.send({ type, id: question.id, answer: said, note: '' }, `Stored: ${said}`)
        }}
        onLater={() => {
          const tomorrow = laterTimes(new Date()).find((one) => one.label === 'Tomorrow')
          if (!tomorrow || act.pending) return
          act.send(
            { type: 'later', matterId: question.id, body: { until: tomorrow.until.toISOString() }, note: '' },
            'Stored: it comes back tomorrow',
          )
        }}
      />
      {act.error ? <Alert tone="bad">{act.error}</Alert> : null}
    </div>
  )
}

/** The card of a matter in Yours, whose own reply stores the answer. */
export function MatterAsked({
  question,
  onAnswer,
  onLater,
}: {
  question: Question
  onAnswer: (said: string) => void
  onLater: () => void
}) {
  const words = useQuestionWords(question)
  return (
    <div className="grid min-w-0" data-testid="question-card">
      <QuestionCard
        {...words}
        {...keptWords(question.id)}
        onAnswer={(answer) => onAnswer('value' in answer ? answer.value : answer.text)}
        onLater={onLater}
      />
    </div>
  )
}

/**
 * The chat's own question: its answers as the agent gave them; words of his own are a message, which closes it.
 * A long reason stands cut until he opens it: the card of basalt-ui cannot fold one (issue_13655).
 * `capped`: over the box of the chat it takes a part of the screen and scrolls within that. `under` stands below it.
 */
export function ChatAsked({
  name,
  thread,
  ask,
  step,
  answered,
  under,
  capped = false,
  onPick,
}: {
  /** the chat's title */
  name: string
  thread: number
  ask: QuestionAsk
  step?: Step
  /** set once it is closed: the card is one line with these words */
  answered?: string
  under?: ReactNode
  capped?: boolean
  /** `own`: words of his own, not one of the answers; a rejected promise keeps his words and says so */
  onPick: (said: string, own: boolean) => void | Promise<unknown>
}) {
  const f = useFormat()
  const now = useNow(60_000)
  const key = chatQuestionKey(thread, ask.n)
  const { question, why } = questionParts(ask.text)
  // about two lines of the card
  const most = useSizeClass() === 'compact' ? 90 : 180
  const long = answered === undefined && why !== undefined && why.length > most
  const [whole, setWhole] = useState(false)
  const card = (
    <QuestionCard
      who={`${name} asks, ${whenWords(new Date(ask.storedAt), new Date(now), f)}`}
      matterId={key}
      {...keptWords(key)}
      question={question}
      why={long && !whole ? cutAtWord(why, most) : why}
      answers={ask.options.map(({ answer, means }) => {
        const leads = plainText(means) ?? ''
        return { value: answer, label: leads === '' ? answer : `${answer}: ${leads}` }
      })}
      proposed=""
      unanswered="If you leave it: the chat waits"
      step={step}
      answered={answered}
      onAnswer={(said) => ('value' in said ? onPick(said.value, false) : onPick(said.text, true))}
    />
  )
  return (
    <div className="grid min-w-0 gap-1" data-testid="question-card">
      {capped ? (
        <ScrollArea aria-label="Question" className="max-h-136">
          {/* room for the card's shadow inside the scroll box */}
          <div className="p-1">{card}</div>
        </ScrollArea>
      ) : (
        card
      )}
      {long || under ? (
        <div className="flex flex-wrap items-center gap-x-4">
          {long ? (
            <Button variant="link" aria-expanded={whole} onClick={() => setWhole(!whole)}>
              {whole ? 'Read less' : 'Read all of it'}
            </Button>
          ) : null}
          {under}
        </div>
      ) : null}
    </div>
  )
}

/** One card at a time: several questions are stepped through by the arrows in the card's head. */
export function QuestionDock({ cards }: { cards: readonly { key: string; render: (step: Step) => ReactNode }[] }) {
  const [at, setAt] = useState<string | null>(null)
  // a card listens for 1 to 4 and Enter wherever nothing is focused: under the Yours panel it is not drawn at all
  const drawn = useRouterState({ select: (state) => yoursOpen(state.location.search) !== null })
  const index = Math.max(
    0,
    cards.findIndex((card) => card.key === at),
  )
  const card = cards[index]
  if (!card || drawn) return null
  return (
    <div key={card.key} className="min-w-0">
      {card.render({ current: index + 1, total: cards.length, onStep: (next) => setAt(cards[next - 1]?.key ?? null) })}
    </div>
  )
}
