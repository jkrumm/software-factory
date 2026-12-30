import { linkOptions } from '@tanstack/react-router'
import { NOW_WORDS } from '@software-factory/contract'
import { OrderGraph, RowList, type RowListItem } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { changeMarkVariants } from 'basalt-ui/ui/change-mark'
import { useState } from 'react'
import { Fold } from '@/components/kit/fold'
import { PlanMarks } from '@/components/mark'
import { changeId, STEP_STATE } from '@/lib/mark'
import { openPeek } from '@/lib/peek'
import {
  CHAPTERS_FROM,
  causeWords,
  looseSteps,
  type PlanChapter,
  planChapters,
  type PlanPageStep,
} from '@/lib/plan-page'

export function stepRow(step: PlanPageStep, detail?: string, value?: string): RowListItem {
  const row = { key: step.id, label: step.name, ...(detail ? { detail } : {}), ...(value ? { value } : {}) }
  if (step.issue === null) return row
  return {
    ...row,
    // the row lights with the marks of its change
    change: changeId(step.issue),
    href: navTarget(linkOptions({ to: '/issues/$id', params: { id: String(step.issue) } })),
  }
}

/** The open steps as a drawing of what waits for what; a list on a narrow page. */
function Drawing({ name, steps, chain }: { name: string; steps: readonly PlanPageStep[]; chain: readonly string[] }) {
  return (
    <OrderGraph
      label={`Order of ${name}`}
      nodes={steps}
      getId={(step) => step.id}
      waitsOn={(step) =>
        step.waits.map(({ id, days }) =>
          days === null ? id : { id, note: days === 1 ? 'a day later' : `${days} days later` },
        )
      }
      step={(step) => ({ name: step.name, weight: step.minutes, chapter: step.chapter })}
      mark={(step) => <span aria-hidden className={changeMarkVariants({ state: STEP_STATE[step.kind] })} />}
      onPress={(step) => {
        if (step.issue !== null) openPeek({ kind: 'issue', id: String(step.issue) })
      }}
      critical={chain}
    />
  )
}

/** One chapter: how far it is and what it waits for; opened, its marks and its steps. */
function Chapter({ chapter, names }: { chapter: PlanChapter; names: ReadonlyMap<string, string> }) {
  const [open, setOpen] = useState(false)
  const count = `${chapter.done} of ${chapter.steps.length}`
  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid="plan-chapter">
      <Fold
        title={chapter.name}
        summary={[count, chapter.waits || (chapter.atWork > 0 ? `${chapter.atWork} ${NOW_WORDS.atWork.word}` : null)]
          .filter(Boolean)
          .join(' · ')}
        quiet
        open={open}
        onOpenChange={setOpen}
      >
        {open ? (
          <RowList
            size={32}
            label={`Steps of ${chapter.name}`}
            items={chapter.steps.map((step) =>
              stepRow(step, step.kind === 'cannot_yet' ? causeWords(step, names) : undefined),
            )}
          />
        ) : null}
      </Fold>
      <PlanMarks name={chapter.name} steps={chapter.steps} />
    </div>
  )
}

function Chapters({ steps, names }: { steps: readonly PlanPageStep[]; names: ReadonlyMap<string, string> }) {
  const chapters = planChapters(steps)
  const open = chapters.filter((chapter) => chapter.done < chapter.steps.length)
  const over = chapters.filter((chapter) => chapter.done === chapter.steps.length)
  const loose = looseSteps(steps)
  const inOver = over.reduce((sum, chapter) => sum + chapter.steps.length, 0)
  return (
    <div className="flex min-w-0 flex-col gap-2" data-testid="plan-chapters">
      {open.map((chapter) => (
        <Chapter key={chapter.name} chapter={chapter} names={names} />
      ))}
      {over.length > 0 ? (
        <Fold title={`${over.length} ${over.length === 1 ? 'chapter is' : 'chapters are'} done, ${inOver} steps`} quiet>
          <div className="flex min-w-0 flex-col gap-2">
            {over.map((chapter) => (
              <Chapter key={chapter.name} chapter={chapter} names={names} />
            ))}
          </div>
        </Fold>
      ) : null}
      {loose > 0 && open.length > 0 ? (
        <p className="pt-1 text-sm text-muted-foreground">
          {loose} {loose === 1 ? 'step waits' : 'steps wait'} for nothing
        </p>
      ) : null}
    </div>
  )
}

/** The order of a plan: the drawing of its open steps, or from CHAPTERS_FROM of them the list of its chapters. */
export function PlanOrder({
  name,
  steps,
  chain,
  names,
}: {
  name: string
  steps: readonly PlanPageStep[]
  chain: readonly string[]
  names: ReadonlyMap<string, string>
}) {
  const open = steps.filter((step) => step.kind !== 'shipped')
  return open.length >= CHAPTERS_FROM ? (
    <Chapters steps={steps} names={names} />
  ) : (
    <Drawing name={name} steps={open} chain={chain} />
  )
}
