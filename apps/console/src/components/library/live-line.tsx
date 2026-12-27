import type { ArtifactDetail, ArtifactPlanLine, ArtifactPlansView } from '@software-factory/contract'
import type { UseQueryResult } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { type ReactNode, useState } from 'react'
import { Card } from 'basalt-ui/ui/card'
import { NativeSelect } from 'basalt-ui/ui/select'
import { Status } from 'basalt-ui/ui/status'
import { Facts } from 'basalt-ui/page'
import { LINK } from '@/components/project/parts'
import { format } from '@/lib/format'
import { DOCUMENT_HOWS, planTone, projectOfPlan } from '@/lib/plan-roadmap'
import { CopyButton } from 'basalt-ui/ui/copy-button'
import { KIND_WORDS } from '@/lib/artifact'
import { InfoIcon } from '@phosphor-icons/react'
import { Button } from 'basalt-ui/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from 'basalt-ui/ui/popover'
import { RichTooltip } from 'basalt-ui/ui/tooltip'

const clock = (at: number): string => format.time(at)

// a link of a line is a 24 px target, 44 px under a finger
const LINE_LINK = `${LINK} inline-flex min-h-6 items-center underline underline-offset-2 pointer-coarse:min-h-11`

/** "State not known since 15:12.": from the first look that found no state, while the line stays. */
function Unknown() {
  const [since] = useState(() => Date.now())
  return <span className="text-muted-foreground">State not known since {clock(since)}.</span>
}

function PlanRow({ plan, asOf, peek }: { plan: ArtifactPlanLine; asOf: number | null; peek: boolean }) {
  return (
    <div className="flex items-baseline gap-3">
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-1">
        <Status tone={asOf === null ? planTone(plan) : 'neutral'}>{`${plan.name}.`}</Status>
        {plan.sentence === null ? <Unknown /> : <span>{plan.sentence}</span>}
        {asOf === null ? null : <span className="text-muted-foreground">As of {clock(asOf)}.</span>}
        {plan.writtenFor !== null && plan.sentence !== null && plan.writtenFor !== plan.total ? (
          <span className="text-muted-foreground">
            This page was written for {format.number(plan.writtenFor)} {plan.writtenFor === 1 ? 'step' : 'steps'}
            {/* a running plan's sentence names its count; a finished one's does not */}
            {plan.state === 'over' ? `, the plan ended with ${format.number(plan.total)}` : ''}.
          </span>
        ) : null}
      </div>
      <Link
        to="/projects/$name/plan"
        params={{ name: projectOfPlan(plan.plan) }}
        data-peek={peek ? undefined : 'off'}
        aria-label={`Open plan ${plan.name}`}
        className={`${LINE_LINK} shrink-0`}
      >
        Open plan
      </Link>
    </div>
  )
}

/**
 * The line's frame. It is one line high while its plans load (a busy section, no text), so the document's text below it does
 * not move when they arrive.
 */
function LineFrame({ busy = false, children }: { busy?: boolean; children?: ReactNode }) {
  return (
    <Card flush render={<section aria-label="Today" />} data-shot="live-line" className="min-w-0">
      <div className="flex min-h-10 flex-col gap-1 px-4 py-2 text-sm" aria-busy={busy || undefined}>
        {children}
      </div>
    </Card>
  )
}

/**
 * How the plans of a document stand today, above its text. The line is the factory's: the author's text is never changed
 * by it. The plans have their own read (`plans`), so the document shows before they are read. `asOf`: the time of the last
 * reading, while the factory cannot be read again; null while the line is current. A document of no plan says its product,
 * with no state.
 */
export function LiveLine({
  detail,
  plans: read,
  peek = false,
}: {
  detail: ArtifactDetail
  plans: UseQueryResult<ArtifactPlansView>
  peek?: boolean
}) {
  // a document of no plan says its product at once: there is nothing to read for it
  if (detail.artifact.plans.length === 0) {
    const { product } = detail.artifact
    return product ? (
      <LineFrame>
        <span>{product}, in no plan.</span>
      </LineFrame>
    ) : null
  }
  const { data } = read
  if (data === undefined) return <LineFrame busy={!read.isError}>{read.isError ? <Unknown /> : null}</LineFrame>
  const asOf = read.isError ? read.dataUpdatedAt : null
  const { plans, newer } = data
  if (plans.length === 0 && !newer) return null
  return (
    <LineFrame>
      {plans.map((plan) => (
        <PlanRow key={plan.plan} plan={plan} asOf={asOf} peek={peek} />
      ))}
      {newer ? (
        <span>
          A newer {KIND_WORDS[detail.artifact.kind].toLowerCase()} of this plan exists:{' '}
          <Link
            to="/artifacts/$id"
            params={{ id: newer.id }}
            data-peek={peek ? undefined : 'off'}
            className={LINE_LINK}
          >
            {newer.title}
          </Link>
        </span>
      ) : null}
    </LineFrame>
  )
}

/** Closed until asked for: what only someone who files or corrects the document needs. */
export function AboutDocument({
  detail,
  plans,
  others,
  compare,
  onCompare,
}: {
  detail: ArtifactDetail
  plans: ArtifactPlanLine[]
  /** the other revisions it can stand beside; none offers no comparison */
  others: number[]
  compare: number | undefined
  onCompare: (next: number | undefined) => void
}) {
  const { artifact } = detail
  const shown = artifact.revisions.find((revision) => revision.n === detail.revision)
  const writer = shown?.writer ?? artifact.writer
  const facts = [
    { label: 'Id', value: artifact.id },
    { label: 'Revision', value: `${detail.revision} of ${artifact.revisions.length}` },
    { label: 'Written by', value: artifact.author === 'lead' ? 'the lead' : 'the factory' },
    {
      label: 'Session',
      value: writer ? [writer.session, writer.tool, writer.machine].filter(Boolean).join(', ') : 'not said',
    },
    ...plans.map((plan, at) => ({
      label: plans.length > 1 ? `Plan ${at + 1} found` : 'Plan found',
      value: `${plan.name}: ${DOCUMENT_HOWS[plan.how]}`,
    })),
  ]
  // `--plan` replaces every plan, so the line names each one it has
  const named = plans.length > 0 ? plans.map((plan) => plan.plan) : ['<project>/<plan>']
  const command = `factory artifact link ${artifact.id} ${named.map((plan) => `--plan ${plan}`).join(' ')}`
  return (
    <Popover>
      <RichTooltip title="About this page">
        <PopoverTrigger
          render={<Button type="button" variant="ghost" size="sm" data-basalt-hit="" aria-label="About this page" />}
        >
          <InfoIcon aria-hidden="true" className="size-4" />
        </PopoverTrigger>
      </RichTooltip>
      <PopoverContent aria-label="About this page" align="end" className="w-96">
        <div className="grid gap-3 text-xs">
          <Facts rows={facts} />
          {others.length > 0 ? (
            <label className="flex items-center justify-between gap-3">
              <span className="whitespace-nowrap text-muted-foreground">Compare with</span>
              <NativeSelect
                aria-label="Compare with"
                size="sm"
                value={compare === undefined ? '' : String(compare)}
                onValueChange={(value) => onCompare(value ? Number(value) : undefined)}
                options={[
                  { value: '', label: 'None' },
                  ...others.map((n) => ({ value: String(n), label: `Revision ${n}` })),
                ]}
              />
            </label>
          ) : null}
          <div className="grid gap-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">To correct the plan:</span>
              <CopyButton value={command} label="command" showLabel />
            </div>
            <code className="font-mono break-all">{command}</code>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
