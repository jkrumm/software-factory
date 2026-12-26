import { type ErrandReply, type Matter, type NeedItem, plainText } from '@software-factory/contract'
import { ArrowUpIcon } from '@phosphor-icons/react'
import { notify, useFormat, useNow } from 'basalt-ui'
import { ControlHome } from 'basalt-ui/controls'
import { useHotkey } from 'basalt-ui/shell'
import { Alert } from 'basalt-ui/ui/alert'
import { Button } from 'basalt-ui/ui/button'
import { Input } from 'basalt-ui/ui/input'
import { useRef, useState } from 'react'
import {
  answerDecision,
  answerGate,
  approveErrand,
  finishErrand,
  lookAndFinishErrand,
  putMatterLater,
  turnBackErrand,
} from '@/lib/api'
import { optionIndex } from '@/lib/needs'
import { useSettle } from '@/lib/settle'
import { laterDay, laterTimes, stepParts } from '@/lib/yours'
import { useDecision } from '@/queries/needs'

const KEYS = [['needs'], ['errands']]
const GONE = 'Already answered elsewhere'
const KEY_OF_OPTION = ['1', '2', '3', '4'] as const

interface Choice {
  answer: string
  does: string
  recommended: boolean
}

/** One act on the matter: `said` is what the toast says is stored; an act with `check` keeps the matter open. */
interface Act {
  run: () => Promise<ErrandReply | null>
  said: string
}

/**
 * The reply to a matter: a choice of a Decision or a gate, the one field for words of his own, and for an Errand the ways
 * to end it. Words in the field go with whatever he presses, and stay there when the send fails.
 */
export function Reply({
  matter,
  items,
  onDone,
  onSeen,
}: {
  matter: Matter
  items: readonly NeedItem[]
  onDone: () => void
  /** what a disagreeing check printed, for The whole text */
  onSeen: (output: string) => void
}) {
  const [words, setWords] = useState('')
  const [later, setLater] = useState(false)
  const [seen, setSeen] = useState(false)
  const now = useNow(60_000)
  const f = useFormat()
  const field = useRef<HTMLInputElement>(null)
  const errands = items.filter((item) => item.kind === 'errand')
  const decision = items.find((item) => item.kind === 'decision')
  const gate = items.find((item) => item.kind === 'gate')
  const approval = matter.need === 'approval'
  const said = words.trim()

  const finished = (message: string) => {
    notify('success', { message })
    onDone()
  }
  const act = useSettle<Act, { reply: ErrandReply | null; said: string }>({
    send: async ({ run, said: stored }) => ({ reply: await run(), said: stored }),
    keys: KEYS,
    onSent: ({ reply, said: stored }) => {
      if (reply?.errand.doneAt !== null) return finished(stored)
      setSeen(true)
      onSeen(reply.check?.output ?? '')
    },
    onConflict: () => finished(GONE),
  })

  /** Every Errand of the matter in turn; the first whose check disagrees ends the run with its reply. */
  const each = async (send: (id: string) => Promise<ErrandReply>): Promise<ErrandReply | null> => {
    for (const item of errands) {
      const reply = await send(item.id)
      if (reply.errand.doneAt === null) return reply
    }
    return null
  }
  /** `note`: what stands in the field goes with an option; words sent alone are the answer itself */
  const choose = (answer: string, note = said) => {
    const stored = `Stored: ${answer}`
    if (decision)
      return act.send({ run: () => answerDecision(decision.id, answer, note).then(() => null), said: stored })
    if (gate) return act.send({ run: () => answerGate(gate.id, answer, note).then(() => null), said: stored })
  }
  const send = () => {
    if (said === '' || act.disabled) return
    if (decision || gate) return choose(said, '')
    act.send({ run: () => each((id) => finishErrand(id, said, 'answered')), said: 'Your answer is stored' })
  }
  const done = () =>
    act.send({
      run: () => each((id) => lookAndFinishErrand(id, said)),
      said: matter.checks === 'none' ? 'Stored as done' : 'I looked: it is done',
    })
  const approve = () =>
    act.send({
      run: async () => {
        for (const item of errands) await approveErrand(item.id, said)
        return null
      },
      said: 'Stored: your yes. It runs now',
    })
  const self = () =>
    act.send({
      run: () => each((id) => turnBackErrand(id, said || 'Do it yourself.')),
      said: 'Stored: the agent tries it itself',
    })
  const notNow = (body: { until: string } | { sign: 'macbook' }, when: string) =>
    act.send({
      run: () => putMatterLater(matter.id, body, said).then(() => null),
      said: `Stored: it comes back ${when}`,
    })

  const gateChoices = (gate?.gate?.answers ?? []).map(({ answer, does }) => ({
    answer,
    does: plainText(does) ?? '',
    recommended: answer === gate?.gate?.default,
  }))

  const writes = errands.length > 0 || Boolean(decision) || Boolean(gate)
  const busy = act.disabled

  return (
    <div className="grid gap-3" data-testid="matter-reply">
      {decision ? <DecisionChoices id={decision.id} disabled={busy} onChoose={choose} /> : null}
      {gateChoices.length === 0 ? null : <Choices choices={gateChoices} disabled={busy} onChoose={choose} />}
      {seen ? (
        <Alert tone="warn">
          My check still sees it: the step is not done yet.
          <Button
            variant="link"
            disabled={busy}
            onClick={() => act.send({ run: () => each((id) => finishErrand(id, said)), said: 'Stored as done' })}
          >
            Close it anyway
          </Button>
        </Alert>
      ) : null}
      {writes ? (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            send()
          }}
        >
          <ControlHome home="command">
            <Input
              ref={field}
              aria-label="Your words"
              autoComplete="off"
              placeholder={decision || gate ? 'Or write your answer' : 'Or write: do it yourself, not now, a question'}
              maxLength={500}
              value={words}
              onChange={(event) => setWords(event.target.value)}
              end={
                <Button
                  type="submit"
                  size="sm"
                  shape="icon"
                  variant="ghost"
                  aria-label="Send"
                  disabled={busy || said === ''}
                >
                  <ArrowUpIcon />
                </Button>
              }
            />
          </ControlHome>
        </form>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {errands.length === 0 ? null : (
          <>
            {approval ? (
              <Button variant="primary" disabled={busy} onClick={approve}>
                Approve
              </Button>
            ) : (
              <Button
                variant={matter.steps.some((step) => stepParts(step).url !== null) ? 'secondary' : 'primary'}
                disabled={busy}
                loading={act.pending}
                onClick={done}
              >
                It is done
              </Button>
            )}
            <Button variant="ghost" disabled={busy} onClick={self}>
              Do it yourself
            </Button>
          </>
        )}
        <Button variant="ghost" disabled={busy} aria-expanded={later} onClick={() => setLater(!later)}>
          Not now
        </Button>
        {act.pending && errands.length > 0 && !approval ? (
          <output className="text-sm text-muted-foreground">Looking</output>
        ) : null}
      </div>
      {later ? (
        <div className="flex flex-wrap items-center gap-2" data-testid="matter-later">
          {laterTimes(new Date(now)).map(({ label, until }) => (
            <Button
              key={label}
              size="sm"
              disabled={busy}
              onClick={() => notNow({ until: until.toISOString() }, f.dateTime(until, 'long'))}
            >
              {label}
            </Button>
          ))}
          <Button size="sm" disabled={busy} onClick={() => notNow({ sign: 'macbook' }, 'when you are at the MacBook')}>
            At the MacBook
          </Button>
          <ControlHome home="command">
            <Input
              type="date"
              aria-label="Not now, until a date"
              autoComplete="off"
              size="sm"
              onChange={(event) => {
                const until = laterDay(event.target.value, new Date(now))
                if (until) notNow({ until: until.toISOString() }, f.dateTime(until, 'long'))
              }}
            />
          </ControlHome>
        </div>
      ) : null}
      {act.error ? <Alert tone="bad">{act.error}</Alert> : null}
    </div>
  )
}

function DecisionChoices({
  id,
  disabled,
  onChoose,
}: {
  id: string
  disabled: boolean
  onChoose: (answer: string) => void
}) {
  const { data } = useDecision(id)
  if (!data) return null
  const recommended = optionIndex(data.options, data.recommendation)
  const choices = data.options.map((option, index) => ({
    answer: option.label,
    does: plainText(option.leadsTo ?? option.cost) ?? '',
    recommended: index === recommended,
  }))
  return <Choices choices={choices} disabled={disabled} onChoose={onChoose} />
}

/** The answers a Decision or a gate offers, the recommended first, each with what it leads to; keys 1 to 4. */
function Choices({
  choices,
  disabled,
  onChoose,
}: {
  choices: readonly Choice[]
  disabled: boolean
  onChoose: (answer: string) => void
}) {
  const ordered = choices.toSorted((a, b) => Number(b.recommended) - Number(a.recommended))
  return (
    <div className="grid gap-4" data-testid="matter-choices">
      {ordered.map((choice, index) => (
        <div key={choice.answer} className="grid gap-1">
          <Button
            variant={choice.recommended ? 'primary' : 'secondary'}
            disabled={disabled}
            onClick={() => onChoose(choice.answer)}
          >
            {choice.answer}
          </Button>
          <p className="text-sm wrap-anywhere text-muted-foreground">
            {choice.recommended ? 'Recommended. ' : ''}
            {choice.does}
          </p>
          <ChoiceKey hotkey={KEY_OF_OPTION[index]} disabled={disabled} run={() => onChoose(choice.answer)} />
        </div>
      ))}
    </div>
  )
}

function ChoiceKey({
  hotkey,
  disabled,
  run,
}: {
  hotkey: (typeof KEY_OF_OPTION)[number] | undefined
  disabled: boolean
  run: () => void
}) {
  useHotkey(hotkey, () => run(), { enabled: !disabled })
  return null
}
