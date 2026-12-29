import type { ReadIssueDetail } from '@software-factory/contract'
import { infoOf } from '@/components/kit/info-hint'
import { needsFilters } from '@/lib/filters'
import { Link, linkOptions } from '@tanstack/react-router'
import { RowList } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { useFormat } from 'basalt-ui'
import { DividedItem, DividedList, Section } from 'basalt-ui/page'
import { Lozenge } from '@/components/kit/lozenge'
import type { Tone } from '@/components/kit/tone'
import { agoWords, askStatusWords, deliveryWords, answeredByWords, verdictWords } from '@/lib/issue'
import { ASK_TONES, type OptionChip, optionChips } from '@/lib/issue-page'
import { ARTIFACT_KIND_LABEL } from '@/lib/needs'
import { Ago } from './ago'
import { LINK_CLASS } from './source-link'

type Issue = ReadIssueDetail
type Ask = Issue['asks'][number]

const CHIP_TONES: Record<OptionChip, Tone> = { Recommended: 'accent', Default: 'neutral', Answer: 'good' }

const EMPTY = 'text-sm text-muted-foreground'

function Labelled({ label, children }: { label: string; children: string }) {
  return (
    <div className="max-w-xl">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="whitespace-pre-wrap">{children}</p>
    </div>
  )
}

function AskBlock({ ask, now, asked }: { ask: Ask; now: number; asked: boolean }) {
  const f = useFormat()
  return (
    <DividedItem className="flex flex-col gap-3">
      <p className="max-w-xl font-medium">{ask.question}</p>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <Lozenge tone={ASK_TONES[ask.status]}>{askStatusWords(ask.status)}</Lozenge>
        <span>
          Asked <Ago iso={ask.askedAt} now={now} className="font-mono" />
        </span>
        {ask.answeredAt ? (
          <span>
            Answered <Ago iso={ask.answeredAt} now={now} className="font-mono" /> {answeredByWords(ask.settledBy)}
          </span>
        ) : null}
      </div>
      {ask.under === undefined ? null : (
        <div className="max-w-xl border-l-2 border-border pl-3">
          <p className="text-xs text-muted-foreground">
            Under your word of {f.date(new Date(ask.under.given), 'long')}
          </p>
          <p className="whitespace-pre-wrap">{ask.under.words}</p>
        </div>
      )}
      {ask.options.length > 0 ? (
        <DividedList padding="compact">
          {ask.options.map((option) => (
            <DividedItem key={option} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0">{option}</span>
              {optionChips(option, ask).map((chip) => (
                <Lozenge key={chip} tone={CHIP_TONES[chip]}>
                  {chip}
                </Lozenge>
              ))}
            </DividedItem>
          ))}
        </DividedList>
      ) : null}
      {ask.recommendation &&
      !ask.options.some((option) => option.trim().toLowerCase() === ask.recommendation.trim().toLowerCase()) ? (
        <Labelled label="Recommendation">{ask.recommendation}</Labelled>
      ) : null}
      {ask.checked ? <Labelled label="Checked">{ask.checked}</Labelled> : null}
      {ask.status === 'open' && !asked ? (
        <Link to="/needs-you" {...needsFilters.field.item.link(ask.id)} className={LINK_CLASS}>
          Answer it on Needs you
        </Link>
      ) : null}
    </DividedItem>
  )
}

export function Checkpoints({ issue, now }: { issue: Issue; now: number }) {
  const f = useFormat()
  return (
    <div className="flex flex-col gap-8 text-sm">
      <Section divided title="Decisions" info={infoOf('decision')} count={issue.asks.length}>
        {issue.asks.length === 0 ? (
          <p className={EMPTY}>The lead asked nothing.</p>
        ) : (
          <DividedList>
            {issue.asks.map((ask) => (
              <AskBlock
                key={ask.id}
                ask={ask}
                now={now}
                asked={issue.atOwner.questions.some((one) => one.id === ask.id)}
              />
            ))}
          </DividedList>
        )}
      </Section>
      <Section divided title="Specs, Concepts and Reports" info={infoOf('artifact')} count={issue.artifacts.length}>
        {issue.artifacts.length === 0 ? (
          <p className={EMPTY}>No Concept, Spec or Report yet.</p>
        ) : (
          <RowList
            size={48}
            label="Specs, Concepts and Reports"
            items={issue.artifacts.map((artifact) => ({
              key: artifact.id,
              label: artifact.title,
              detail: [
                verdictWords(artifact.verdict, artifact.verdictBy),
                `${artifact.revisions} ${artifact.revisions === 1 ? 'revision' : 'revisions'}`,
                artifact.linked ? 'linked' : null,
              ]
                .filter(Boolean)
                .join(' · '),
              place: ARTIFACT_KIND_LABEL[artifact.kind] ?? artifact.kind,
              value: agoWords(artifact.at, now),
              valueTooltip: f.dateTime(new Date(artifact.at), 'long'),
              href: navTarget(linkOptions({ to: '/artifacts/$id', params: { id: artifact.id } })),
            }))}
          />
        )}
      </Section>
      <Section divided title="Notes you sent" count={issue.notes.length}>
        {issue.notes.length === 0 ? (
          <p className={EMPTY}>You sent no note.</p>
        ) : (
          <DividedList>
            {issue.notes.map((note) => (
              <DividedItem key={`${note.at}|${note.text}`} className="flex flex-col gap-1">
                <p className="max-w-xl whitespace-pre-wrap">{note.text}</p>
                <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                  <Ago iso={note.at} now={now} className="font-mono" />
                  <span>{deliveryWords(note.delivered)}</span>
                </p>
              </DividedItem>
            ))}
          </DividedList>
        )}
      </Section>
    </div>
  )
}
