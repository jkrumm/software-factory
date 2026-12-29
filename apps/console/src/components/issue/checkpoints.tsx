import type { ReadIssueDetail } from '@software-factory/contract'
import { infoOf } from '@/components/kit/info-hint'
import { needsFilters } from '@/lib/filters'
import { Link } from '@tanstack/react-router'
import { useFormat } from 'basalt-ui'
import { DividedItem, DividedList, Section } from 'basalt-ui/page'
import { Lozenge } from '@/components/kit/lozenge'
import type { Tone } from '@/components/kit/tone'
import { askStatusWords, deliveryWords, answeredByWords, verdictWords } from '@/lib/issue'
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
          <DividedList padding="none">
            {issue.artifacts.map((artifact) => (
              <DividedItem key={artifact.id}>
                <Link
                  to="/artifacts/$id"
                  params={{ id: artifact.id }}
                  // oxlint-disable-next-line basalt/app-spacing -- optical offset: the hover surface reaches 8 px past the row's text, which stays aligned with the section's heading; no basalt-ui gap
                  className="-mx-2 flex flex-wrap items-baseline gap-x-4 gap-y-1 rounded-md px-2 py-2.5 outline-none transition-colors hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <span className="w-20 shrink-0 text-xs text-muted-foreground">
                    {ARTIFACT_KIND_LABEL[artifact.kind] ?? artifact.kind}
                  </span>
                  <span className="min-w-0 flex-1 font-medium">
                    {artifact.title}
                    {artifact.linked ? (
                      <span className="pl-2 text-xs font-normal text-muted-foreground">linked</span>
                    ) : null}
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {artifact.revisions} {artifact.revisions === 1 ? 'revision' : 'revisions'}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {verdictWords(artifact.verdict, artifact.verdictBy)}
                  </span>
                  <Ago iso={artifact.at} now={now} className="font-mono text-xs text-muted-foreground" />
                </Link>
              </DividedItem>
            ))}
          </DividedList>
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
