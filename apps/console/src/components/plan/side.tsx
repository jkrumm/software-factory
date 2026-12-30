import type { PlanDocument, PlanRoadmapEntry, PlanRoadmapMark } from '@software-factory/contract'
import { Link, linkOptions } from '@tanstack/react-router'
import { RowList } from 'basalt-ui/cards'
import { Bars, ChartCard } from 'basalt-ui/charts'
import { Facts, Section } from 'basalt-ui/page'
import { navTarget } from 'basalt-ui/router'
import { Button } from 'basalt-ui/ui/button'
import { useState } from 'react'
import { format } from '@/lib/format'
import { markLine, projectOfPlan } from '@/lib/plan-roadmap'
import { type PlanPageStep, shippedByDay } from '@/lib/plan-page'
import { usePlanWords } from '@/queries/plans'
import { useAllThreads } from '@/queries/threads'

const DOCUMENTS_SHOWN = 4
const CHOICES_SHOWN = 4

const day = (at: string): string => format.date(new Date(at), 'day')

/** The chats that hold the plan, the longest held first. */
function Chats({ plan }: { plan: string }) {
  const threads = useAllThreads().data?.threads ?? []
  const own = threads.filter((chat) => chat.plans.some((one) => one.plan === plan))
  if (own.length === 0) return null
  return (
    <Section title={own.length === 1 ? 'Its chat' : 'Its chats'}>
      <RowList
        size={48}
        label="Chats of this plan"
        items={own.map((chat) => ({
          key: String(chat.thread),
          label: chat.title,
          detail: chat.sentence,
          href: navTarget(linkOptions({ to: '/chats/$id', params: { id: String(chat.thread) } })),
        }))}
      />
    </Section>
  )
}

function Documents({ documents }: { documents: readonly PlanDocument[] }) {
  if (documents.length === 0) return null
  return (
    <Section title="Documents">
      <RowList
        size={32}
        label="Documents of this plan"
        items={documents.slice(0, DOCUMENTS_SHOWN).map((one) => ({
          key: one.id,
          label: one.title,
          value: day(one.at),
          href: navTarget(linkOptions({ to: '/artifacts/$id', params: { id: one.id } })),
        }))}
      />
    </Section>
  )
}

function ShippedByDay({ steps }: { steps: readonly PlanPageStep[] }) {
  // UTC days, as the roadmap counts its closes
  const days = shippedByDay(steps, (at) => at.slice(0, 10))
  if (days.length === 0) return null
  const total = days.reduce((sum, one) => sum + one.count, 0)
  return (
    <ChartCard
      title="Shipped each day"
      // the default is half the card's width: in the one column of a narrow page that is most of the screen
      height="short"
      figure={{ value: format.number(total), period: days.length === 1 ? 'in a day' : `in ${days.length} days` }}
      chart={(box) => (
        <Bars
          label="Steps of the plan shipped each day"
          height={box.height}
          data={days}
          x={{ value: (row) => day(row.day) }}
          y={{ format: (value: number) => format.number(value) }}
          series={[{ mark: 'bar' as const, key: 'shipped', label: 'Shipped', y: (row) => row.count }]}
        />
      )}
    />
  )
}

const seatWords = (steps: readonly PlanPageStep[]): string | null => {
  const open = steps.flatMap((step) => (step.kind === 'shipped' || !step.seat ? [] : [step.seat]))
  const counted = Map.groupBy(open, (seat) =>
    [seat.tier.charAt(0).toUpperCase() + seat.tier.slice(1), seat.effort].filter(Boolean).join(', '),
  )
  const words = [...counted].map(([name, own]) => `${own.length} on ${name}`).join('; ')
  return words === '' ? null : words
}

/** What is measured, who builds it, what comes next and what lies ahead. */
function About({ entry, steps }: { entry: PlanRoadmapEntry; steps: readonly PlanPageStep[] }) {
  const measured = entry.measures.map((one) => (one.at ? `${one.figure}, read ${day(one.at)}` : one.figure)).join('; ')
  const agents = seatWords(steps)
  const ahead = entry.marks.map((mark: PlanRoadmapMark) => markLine(mark))
  return (
    <Section title="About it">
      <Facts
        layout="stacked"
        columns={2}
        rows={[
          // with every step shipped the head already says what comes next
          ...(entry.built < entry.buildTotal ? [{ label: 'Next', value: entry.next }] : []),
          { label: 'Builds', value: entry.about.join(', ') || projectOfPlan(entry.plan) },
          ...(measured ? [{ label: 'Measured', value: measured }] : []),
          ...(agents ? [{ label: 'Agents', value: agents }] : []),
          ...(ahead.length > 0 ? [{ label: 'Ahead', value: ahead.join('; ') }] : []),
        ]}
      />
    </Section>
  )
}

/** The choices made for him on the way, the newest first; a press opens the change that made one. */
function Decided({ plan }: { plan: string }) {
  const words = usePlanWords(plan)
  const [all, setAll] = useState(false)
  if (words.isError) return <p className="text-sm text-muted-foreground">What was decided could not be read.</p>
  const lines = words.data?.decided ?? []
  if (lines.length === 0) return null
  return (
    <Section title="Decided for you" count={lines.length + (words.data?.decidedHidden ?? 0)}>
      <ul className="flex min-w-0 flex-col gap-2 text-sm">
        {(all ? lines : lines.slice(0, CHOICES_SHOWN)).map((line) => (
          <li key={line.undo.id} className="min-w-0 wrap-anywhere">
            {line.issue ? (
              <Link
                to="/issues/$id"
                params={{ id: line.issue.replace('issue_', '') }}
                className="underline-offset-2 hover:underline"
              >
                {line.choice}
              </Link>
            ) : (
              line.choice
            )}
          </li>
        ))}
      </ul>
      {all && (words.data?.decidedHidden ?? 0) > 0 ? (
        <p className="text-sm text-muted-foreground">{words.data?.decidedHidden} older ones are not listed.</p>
      ) : null}
      {lines.length > CHOICES_SHOWN ? (
        <Button variant="ghost" size="sm" className="self-start" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `${lines.length - CHOICES_SHOWN} more`}
        </Button>
      ) : null}
    </Section>
  )
}

/** The side of a plan's page: its chat, documents, days, facts and what was decided. */
export function PlanSide({
  plan,
  documents,
  steps,
  entry,
}: {
  plan: string
  documents: readonly PlanDocument[]
  steps: readonly PlanPageStep[]
  entry: PlanRoadmapEntry | null
}) {
  return (
    <div className="flex min-w-0 flex-col gap-8">
      <Chats plan={plan} />
      <Documents documents={documents} />
      <ShippedByDay steps={steps} />
      {entry ? <About entry={entry} steps={steps} /> : null}
      <Decided plan={plan} />
      <Link
        to="/projects/$name/plan"
        params={{ name: projectOfPlan(plan) }}
        className="self-start rounded-sm py-1 text-sm text-muted-foreground underline-offset-2 focus-ring hover:underline"
      >
        Every row of the plan
      </Link>
    </div>
  )
}
