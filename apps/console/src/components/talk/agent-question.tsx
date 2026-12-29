import { ArrowUpIcon } from '@phosphor-icons/react'
import type { Question } from '@software-factory/contract'
import { useQueryClient } from '@tanstack/react-query'
import { useFormat } from 'basalt-ui'
import { Alert } from 'basalt-ui/ui/alert'
import { Button } from 'basalt-ui/ui/button'
import { ControlHome } from 'basalt-ui/controls'
import { Input } from 'basalt-ui/ui/input'
import { useState } from 'react'
import { useAnswer } from '@/components/yours/answer'
import { threadKey } from '@/queries/threads'
import { AskBox } from './ask-card.tsx'

/**
 * The oldest question an agent under this chat asks him, over the box until it is answered. An answer goes straight to
 * that agent; the next one then takes its place.
 */
export function AgentQuestion({ thread, questions }: { thread: number; questions: readonly Question[] }) {
  const [question] = questions
  if (!question) return null
  return <Asked key={question.id} thread={thread} question={question} of={questions.length} />
}

function Asked({ thread, question, of }: { thread: number; question: Question; of: number }) {
  const client = useQueryClient()
  const f = useFormat()
  const [picked, setPicked] = useState<string | null>(null)
  const [words, setWords] = useState('')
  const act = useAnswer(question.id, {
    onDone: () => void client.invalidateQueries({ queryKey: threadKey(thread) }),
  })
  const answer = (said: string) => {
    if (act.pending) return
    setPicked(said)
    act.send({ type: 'decision', id: question.id, answer: said, note: '' }, `Stored: ${said}`)
  }
  const options = question.answers.map(({ answer: label, means }, index) => ({
    answer: label,
    means: index === question.proposed ? `Proposed: ${means}` : means,
  }))
  return (
    <div className="grid gap-1" data-testid="talk-agent-question">
      <AskBox
        open={!act.pending}
        picked={picked}
        onPick={answer}
        options={options}
        title={
          <>
            <p className="text-sm font-normal text-muted-foreground">
              {question.change} asks{of > 1 ? `, 1 of ${of}` : ''}
            </p>
            <p>{question.matter}</p>
          </>
        }
      >
        {question.otherwise === '' ? null : (
          <p className="text-sm text-muted-foreground">
            If you don't answer: {question.otherwise}
            {question.defaultAt ? ` (${f.dateTime(new Date(question.defaultAt), 'long')})` : ''}
          </p>
        )}
        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (words.trim() !== '') answer(words.trim())
          }}
        >
          <ControlHome home="command">
            <Input
              aria-label="Your own answer"
              autoComplete="off"
              placeholder="Write your own answer"
              maxLength={500}
              value={words}
              onChange={(event) => setWords(event.target.value)}
              end={
                <Button type="submit" size="sm" shape="icon" variant="ghost" aria-label="Send" disabled={act.pending}>
                  <ArrowUpIcon />
                </Button>
              }
            />
          </ControlHome>
        </form>
      </AskBox>
      {act.error ? <Alert tone="bad">{act.error}</Alert> : null}
    </div>
  )
}
