import type { LibraryDocument, LibraryPlan } from '@software-factory/contract'
import { Link, linkOptions } from '@tanstack/react-router'
import { RowList, type RowListProps } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import type { ReactNode } from 'react'
import { markOf, plainSentence, planStateWords, titleIn, whenWords } from '@/lib/library'
import { planPage } from '@/lib/plan-page'

export const ROW_FOCUS =
  'rounded-sm outline-none underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50'

/** The whole row is the link's hit area (the row is `relative`). */
const WHOLE_ROW =
  'underline-offset-4 outline-none hover:underline after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset'

/** A link to a document: its page, not the peek, and the page knows that Back leads here. */
export function DocumentLink({ id, className, children }: { id: string; className?: string; children: ReactNode }) {
  return (
    <Link
      to="/artifacts/$id"
      params={{ id }}
      state={{ fromLibrary: true }}
      data-peek="off"
      data-document={id}
      data-keynav=""
      className={className ?? WHOLE_ROW}
    >
      {children}
    </Link>
  )
}

/** One line of a document: title and first sentence, its mark or place, minutes to read and when it was written. */
function rowOf(
  document: LibraryDocument,
  { sent, planSteps, planName, place, now }: RowFacts & { sent: number },
): NonNullable<RowListProps['items']>[number] {
  // where the rows name their place, the section says what they are and the mark is not said again
  const mark = markOf(document, sent, planSteps)
  const sentence = plainSentence(document.sentence)
  const at = place ? place(document) : (mark?.words ?? null)
  return {
    key: document.id,
    label: titleIn(document.title, planName),
    ...(sentence ? { detail: sentence } : {}),
    ...(at ? { place: at } : {}),
    seat: `${document.minutes} min`,
    value: whenWords(document.at, now),
    // the page, not the peek, and the page knows that Back leads here
    href: navTarget(linkOptions({ to: '/artifacts/$id', params: { id: document.id }, state: { fromLibrary: true } })),
    data: { 'data-peek': 'off', 'data-document': document.id, ...(mark ? { 'data-mark': mark.words } : {}) },
  }
}

interface RowFacts {
  planSteps: number | null
  planName: string | null
  /** what stands in the place column instead of the row's mark */
  place: ((document: LibraryDocument) => string | null) | undefined
  now: number
}

export function DocumentRows({
  documents,
  sent,
  planSteps = null,
  planName = null,
  place,
  now,
  label = 'Documents',
}: {
  documents: readonly LibraryDocument[]
  sent: ReadonlyMap<string, number>
  planSteps?: number | null
  planName?: string | null
  place?: (document: LibraryDocument) => string | null
  now: number
  label?: string
}) {
  return (
    <RowList
      size={32}
      label={label}
      items={documents.map((document) =>
        rowOf(document, { sent: sent.get(document.id) ?? 0, planSteps, planName, place, now }),
      )}
    />
  )
}

export function PlanName({ group }: { group: LibraryPlan }) {
  if (!group.plan) return null
  return (
    <Link {...planPage(group.plan)} className={ROW_FOCUS}>
      {group.name ?? group.plan}
    </Link>
  )
}

/** A plan's name and how far it is at the left, its documents at the right; on a phone the name stands above them. */
export function PlanBlock({
  name,
  group,
  documents,
  sent,
  now,
}: {
  name: ReactNode
  group?: LibraryPlan
  documents: readonly LibraryDocument[]
  sent: ReadonlyMap<string, number>
  now: number
}) {
  const facts = group ? planStateWords(group) : ''
  return (
    <div className="grid min-w-0 gap-x-4 border-t @regular:grid-cols-4" data-plan={group?.plan ?? ''}>
      <p className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 self-start py-1.5 text-sm text-muted-foreground">
        <span className="min-w-0 wrap-anywhere">{name}</span>
        {facts ? <span className="tabular-nums">{facts}</span> : null}
      </p>
      <div className="min-w-0 @regular:col-span-3">
        <DocumentRows
          documents={documents}
          sent={sent}
          planSteps={group?.total ?? null}
          planName={group?.name ?? null}
          label={group?.name ?? 'Documents without a plan'}
          now={now}
        />
      </div>
    </div>
  )
}
