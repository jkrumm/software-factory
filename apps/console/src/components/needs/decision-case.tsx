import type { DecisionView, SpecHead } from '@software-factory/contract'
import { DECISION_CLASS_WORDS } from '@software-factory/contract'
import { type ReactNode, useState } from 'react'
import { Fold, InfoHint, Lozenge } from '@/components/kit'
import { ControlHome } from 'basalt-ui/controls'
import { CardGrid } from 'basalt-ui/page'
import { Alert } from 'basalt-ui/ui/alert'
import { Button } from 'basalt-ui/ui/button'
import { Input } from 'basalt-ui/ui/input'
import { Textarea } from 'basalt-ui/ui/textarea'
import { DECISION_CLASS_LABEL, optionIndex, silenceWords } from '@/lib/needs'
import { cn } from 'basalt-ui/core/cn'
import { ExhibitFigure } from './exhibit'
import { Labelled } from './headings'

export interface DecisionCaseProps {
  data: DecisionView
  /** false once it is answered: the options stay, the buttons go */
  open: boolean
  disabled: boolean
  error: string | null
  now: number
  /** the Build and Decided of the Spec the question belongs to, once read */
  spec: SpecHead | null
  /** what waits behind this answer: the Issues and rows it holds, as words, and what happens with no answer */
  behind: readonly string[]
  /** the option he chose, with his note */
  onAnswer: (answer: string, note: string) => void
}

const Prose = ({ children }: { children: ReactNode }) => (
  <p className="text-sm wrap-anywhere whitespace-pre-wrap">{children}</p>
)

/**
 * A Decision as a case: the question, why it is the owner's, the exhibit that shows the change, and the options as buttons
 * that each say what they lead to. What the lead checked, the Spec's Build and Decided, what each choice costs later and what
 * waits behind the answer are folds, closed: the card above them is what he reads and answers from. A Decision asked before
 * the form had a class, an exhibit or a leads-to shows the old fields in their place.
 */
export function DecisionCase({ data, open, disabled, error, now, spec, behind, onAnswer }: DecisionCaseProps) {
  const [note, setNote] = useState('')
  const [own, setOwn] = useState('')
  const recommended = optionIndex(data.options, data.recommendation)
  const silent = data.defaultAt && data.noAnswer.default ? optionIndex(data.options, data.noAnswer.default) : -1
  return (
    <div className="grid gap-5" data-decision-case>
      <div data-above-folds className="grid gap-5">
        <div className="grid gap-2">
          {/* oxlint-disable-next-line basalt/primitive-bypass -- the question is the case's headline, larger than a card title and never cut; Section and CardBand draw a title-size heading */}
          <h3 className="font-heading text-xl font-semibold tracking-tight wrap-anywhere">{data.question}</h3>
          {data.class ? (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
              <span title={DECISION_CLASS_WORDS[data.class]} className="inline-flex items-center gap-1">
                <Lozenge tone="accent">{DECISION_CLASS_LABEL[data.class]}</Lozenge>
                <InfoHint word="decision" />
              </span>
              {data.whyYours ? <span className="wrap-anywhere">{data.whyYours}</span> : null}
            </p>
          ) : null}
        </div>
        {data.exhibit ? <ExhibitFigure exhibit={data.exhibit} /> : null}
        <CardGrid>
          <ul className="contents">
            {data.options.map((option, index) => {
              const isRecommended = index === recommended
              return (
                <li
                  key={option.label}
                  data-recommended={isRecommended}
                  className={cn(
                    'flex min-w-0 flex-col gap-2.5 rounded-xl p-4',
                    isRecommended ? 'bg-primary/8 ring-1 ring-primary/40' : 'bg-muted/40',
                  )}
                >
                  {isRecommended || !option.reversible || index === silent ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {isRecommended ? <Lozenge tone="accent">Recommended</Lozenge> : null}
                      {!option.reversible ? <Lozenge tone="warn">Cannot be undone</Lozenge> : null}
                      {index === silent && data.defaultAt ? (
                        <span className="text-xs text-muted-foreground">{silenceWords(data.defaultAt, now)}</span>
                      ) : null}
                    </div>
                  ) : null}
                  {open ? (
                    <Button
                      // oxlint-disable-next-line shadcn/no-restyle -- an option's label is the lead's own words and wraps onto as many lines as it needs; Button's sizes are one fixed height
                      className="h-auto justify-start py-2 text-left whitespace-normal"
                      variant={isRecommended ? 'primary' : 'secondary'}
                      disabled={disabled}
                      title={`Changing it later: ${option.cost}`}
                      onClick={() => onAnswer(option.label, note.trim())}
                    >
                      {option.label}
                    </Button>
                  ) : (
                    <p className="text-base font-semibold wrap-anywhere">{option.label}</p>
                  )}
                  <p className="text-sm wrap-anywhere text-muted-foreground">{option.leadsTo ?? option.cost}</p>
                </li>
              )
            })}
          </ul>
        </CardGrid>
        {open ? (
          <ControlHome home="command">
            <Input
              aria-label="A note for the lead, sent with your choice"
              placeholder="A note for the lead (optional)"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </ControlHome>
        ) : null}
      </div>
      <div data-folds className="grid gap-1">
        <Fold title="What the lead checked">
          <Prose>{data.checked}</Prose>
        </Fold>
        {data.spec ? (
          <Fold title="The Spec: Build and Decided">
            {spec?.build || spec?.decided ? (
              <div className="grid gap-3">
                {spec.build ? (
                  <Labelled label="Build">
                    <Prose>{spec.build}</Prose>
                  </Labelled>
                ) : null}
                {spec.decided ? (
                  <Labelled label="Decided">
                    <Prose>{spec.decided}</Prose>
                  </Labelled>
                ) : null}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">The Spec has no Build or Decided section to show.</p>
            )}
          </Fold>
        ) : null}
        <Fold title="What each choice costs later">
          <ul className="grid gap-1.5 text-sm">
            {data.options.map((option) => (
              <li key={option.label} className="wrap-anywhere">
                <span className="font-semibold">{option.label}</span>: {option.cost}
              </li>
            ))}
          </ul>
        </Fold>
        <Fold title="What waits behind this answer">
          <div className="grid gap-1.5 text-sm">
            {behind.map((line) => (
              <p key={line} className="wrap-anywhere">
                {line}
              </p>
            ))}
          </div>
        </Fold>
        {open ? (
          <Fold title="Answer in your own words">
            <form
              className="grid gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                if (own.trim()) onAnswer(own.trim(), note.trim())
              }}
            >
              <Textarea
                aria-label="Your own answer"
                placeholder="The lead reads your words as the answer and goes on"
                value={own}
                onChange={(event) => setOwn(event.target.value)}
              />
              <Button
                className="justify-self-start"
                type="submit"
                variant="secondary"
                disabled={disabled || !own.trim()}
              >
                Send answer
              </Button>
            </form>
          </Fold>
        ) : null}
      </div>
      {error ? <Alert tone="bad">{error}</Alert> : null}
    </div>
  )
}
