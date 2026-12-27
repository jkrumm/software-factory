import { type Matter, type NeedItem, plainText } from '@software-factory/contract'
import { ArrowUpIcon } from '@phosphor-icons/react'
import { useControl, useFormat, useNow } from 'basalt-ui'
import { ControlHome } from 'basalt-ui/controls'
import { vars } from 'basalt-ui/core/cn'
import { useHotkey } from 'basalt-ui/shell'
import { Alert } from 'basalt-ui/ui/alert'
import { Button } from 'basalt-ui/ui/button'
import { Checkbox } from 'basalt-ui/ui/checkbox'
import { Input } from 'basalt-ui/ui/input'
import { useId, useState } from 'react'
import { useKeyboardInset } from '@/lib/keyboard-inset'
import { optionIndex } from '@/lib/needs'
import { keepDraft, replyDrafts } from '@/lib/outbox'
import { laterDay, laterTimes, stepParts } from '@/lib/yours'
import { useDecision } from '@/queries/needs'
import { useAnswer } from './answer.ts'

const KEY_OF_OPTION = ['1', '2', '3', '4'] as const

interface Choice {
  answer: string
  does: string
  recommended: boolean
}

/**
 * The reply to a matter: a choice of a Decision or a gate, the one field for words of his own, and for an Errand the ways
 * to end it. Words in the field go with whatever he presses, stay on the device until they are stored, and an answer
 * without a connection is kept and sent later (`lib/outbox.ts`). On a phone the field and the buttons are the foot.
 */
export function Reply({
  matter,
  items,
  phone,
  runs = false,
  alone = false,
  onDone,
  onSeen,
}: {
  /** Run stands at the command's step and is the one primary act */
  runs?: boolean
  /** in the sitting, where the ways to end it stand right under the field */
  alone?: boolean
  matter: Matter
  items: readonly NeedItem[]
  phone: boolean
  onDone: () => void
  /** what a disagreeing check printed, for The whole text */
  onSeen: (output: string) => void
}) {
  const [drafts] = useControl(replyDrafts)
  const words = drafts[matter.id] ?? ''
  const [later, setLater] = useState(false)
  const [seen, setSeen] = useState(false)
  // off each time: a word that holds is given on purpose
  const [fromNowOn, setFromNowOn] = useState(false)
  const tickId = useId()
  const now = useNow(60_000)
  const f = useFormat()
  const inset = useKeyboardInset()
  const errands = items.filter((item) => item.kind === 'errand')
  const decision = items.find((item) => item.kind === 'decision')
  const gate = items.find((item) => item.kind === 'gate')
  const approval = matter.need === 'approval'
  const said = words.trim()
  const ids = errands.map((item) => item.id)

  const act = useAnswer(matter.id, {
    onDone,
    onOpen: (reply) => {
      setSeen(true)
      onSeen(reply.check?.output ?? '')
    },
  })

  /** `note`: what stands in the field goes with an option; words sent alone are the answer itself */
  const choose = (answer: string, note = said) => {
    const stored = `Stored: ${answer}`
    if (decision) {
      const word = fromNowOn && matter.covers !== undefined ? { fromNowOn: true } : {}
      return act.send({ type: 'decision', id: decision.id, answer, note, ...word }, stored)
    }
    if (gate) return act.send({ type: 'gate', id: gate.id, answer, note }, stored)
  }
  const send = () => {
    if (said === '' || act.pending) return
    if (decision || gate) return choose(said, '')
    act.send({ type: 'finish', ids, note: said, outcome: 'answered' }, 'Your answer is stored')
  }
  const done = () =>
    act.send({ type: 'look', ids, note: said }, matter.checks === 'none' ? 'Stored as done' : 'I looked: it is done')
  const approve = () => act.send({ type: 'approve', ids, note: said }, 'Stored: your yes. It runs now')
  const self = () => act.send({ type: 'turnBack', ids, note: said }, 'Stored: the agent tries it itself')
  const notNow = (body: { until: string } | { sign: 'macbook' }, when: string) =>
    act.send({ type: 'later', matterId: matter.id, body, note: said }, `Stored: it comes back ${when}`)

  const gateChoices = (gate?.gate?.answers ?? []).map(({ answer, does }) => ({
    answer,
    does: plainText(does) ?? '',
    recommended: answer === gate?.gate?.default,
  }))

  const writes = errands.length > 0 || Boolean(decision) || Boolean(gate)
  const busy = act.pending

  const choices = (
    <>
      {decision ? <DecisionChoices id={decision.id} disabled={busy} onChoose={choose} /> : null}
      {decision && matter.covers !== undefined ? (
        <div className="grid gap-1" data-testid="from-now-on">
          <ControlHome home="command">
            <div className="flex items-start gap-2 text-sm pointer-coarse:py-1">
              <Checkbox
                id={tickId}
                checked={fromNowOn}
                disabled={busy}
                onCheckedChange={(next) => setFromNowOn(next)}
              />
              <label htmlFor={tickId} className="grid min-w-0 gap-1">
                <span>And from now on</span>
                <span className="wrap-anywhere text-muted-foreground">{matter.covers}</span>
              </label>
            </div>
          </ControlHome>
        </div>
      ) : null}
      {gateChoices.length === 0 ? null : <Choices choices={gateChoices} disabled={busy} onChoose={choose} />}
      {seen ? (
        <Alert tone="warn">
          My check still sees it: the step is not done yet.
          <Button
            variant="link"
            disabled={busy}
            onClick={() => act.send({ type: 'finish', ids, note: said, outcome: 'done' }, 'Stored as done')}
          >
            Close it anyway
          </Button>
        </Alert>
      ) : null}
    </>
  )
  const foot = (
    <>
      {writes ? (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            send()
          }}
        >
          {/* the field is drawn lower than a thumb: the strip around it focuses it too */}
          <label className={phone ? 'flex min-h-11 items-center' : 'contents'}>
            <ControlHome home="command">
              <Input
                aria-label="Your words"
                autoComplete="off"
                placeholder={
                  decision || gate
                    ? 'Or write your answer'
                    : alone
                      ? 'Or write a question'
                      : 'Or write: do it yourself, not now, a question'
                }
                maxLength={500}
                value={words}
                onChange={(event) => keepDraft(matter.id, event.target.value)}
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
          </label>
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
                variant={runs || matter.steps.some((step) => stepParts(step).url !== null) ? 'secondary' : 'primary'}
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
    </>
  )

  if (!phone)
    return (
      <div className="grid gap-3" data-testid="matter-reply">
        {choices}
        {foot}
      </div>
    )
  return (
    <>
      <div className="grid gap-3 empty:hidden">{choices}</div>
      {/* last in the matter, held at the foot of the screen and lifted over a keyboard that covers it */}
      <div
        className="sticky bottom-(--keyboard) z-sticky mt-auto grid gap-3 bg-surface py-3"
        style={vars({ '--keyboard': `${inset}px` })}
        data-testid="matter-reply"
      >
        {foot}
      </div>
    </>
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
