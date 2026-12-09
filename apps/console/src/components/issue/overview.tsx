import type { ReadIssueDetail } from '@software-factory/contract'
import { externalHref } from 'basalt-ui'
import { EventList, RowList, type RowListProps } from 'basalt-ui/cards'
import type { ComponentProps } from 'react'
import { Section } from '@/components/kit/section'
import { agoWords, originWords, triageKindWords, trustWords } from '@/lib/issue'
import { descriptions, type Milestone, milestones, triageAt } from '@/lib/issue-page'
import { signalParts, sourceLabel } from '@/lib/plain'
import { AgentWork } from './agent'
import { isOutsideLink } from './source-link'

type Issue = ReadIssueDetail
type SignalEntry = ComponentProps<typeof EventList>['items'][number]

/** A signal's words as one string, its times as "5 min ago". */
const signalWords = (value: string, now: number): string =>
  signalParts(value)
    .map((part) => (part.kind === 'time' ? agoWords(part.iso, now) : part.text))
    .join('')

/** How the Issue came to be: each signal whole, newest amendment last. */
function Triage({ issue, now }: { issue: Issue; now: number }) {
  const items = issue.triage.map((line, index): SignalEntry => {
    const kind = [`${triageKindWords(line.kind)}, ${trustWords(line.trust)}`, sourceLabel(line.source)]
      .filter(Boolean)
      .join(' · ')
    const title = signalWords(line.title, now)
    const text = signalWords(line.text, now)
    const body = [title ? kind : '', text].filter(Boolean).join('\n')
    const item = {
      id: `${line.at}|${line.title}|${line.text}`,
      at: new Date(triageAt(issue, index)),
      actor: `${index === 0 ? 'Filed by' : 'Amended by'} ${originWords(line.origin).toLowerCase()} ·`,
      title: title || kind,
      ...(body ? { body } : {}),
    }
    return isOutsideLink(line.link) ? { ...item, href: externalHref(line.link) } : item
  })
  return <EventList title="How it came to be" headingLevel={2} text="whole" bodyRows="fit" now={now} items={items} />
}

const MARKS: Record<NonNullable<Milestone['mark']>, Partial<RowListProps['items'][number]>> = {
  you: { status: { tone: 'warn', label: 'waits for you' } },
  next: { value: 'next' },
  later: { value: 'later' },
}

/** The milestones, the next one marked. */
function Standing({ issue, now }: { issue: Issue; now: number }) {
  const rows = milestones(issue)
  return (
    <RowList
      title="Where it stands"
      headingLevel={2}
      separator="hairline"
      bodyRows={rows.length}
      items={rows.map((row): RowListProps['items'][number] => ({
        key: row.key,
        label: row.label,
        labelLines: 2,
        ...(row.at ? { value: agoWords(row.at, now) } : {}),
        ...(row.mark ? MARKS[row.mark] : {}),
      }))}
    />
  )
}

export function Overview({ issue, now }: { issue: Issue; now: number }) {
  // what the header did not say; an `about` that repeats the title or is a cut fragment says nothing
  const about = descriptions(issue).overview
  return (
    <div className="flex flex-col gap-8 pt-2">
      <Standing issue={issue} now={now} />
      {about ? (
        <Section title="What it is">
          <p className="max-w-xl text-sm">{about}</p>
        </Section>
      ) : null}
      {issue.triage.length > 0 ? <Triage issue={issue} now={now} /> : null}
      <AgentWork issue={issue} now={now} />
    </div>
  )
}
