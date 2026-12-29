import type { LibraryDocument, LibraryPlan } from '@software-factory/contract'
import { Link, linkOptions } from '@tanstack/react-router'
import { RowList, type RowListProps } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import type { ReactNode } from 'react'
import { markOf, plainSentence, planStateWords, projectOfPlan, titleIn, whenWords } from '@/lib/library'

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

/** One document: title, first sentence, its one mark, when and how long it takes to read. */
function rowOf(
  document: LibraryDocument,
  { sent, planSteps, planName, now }: { sent: number; planSteps: number | null; planName: string | null; now: number },
): NonNullable<RowListProps['items']>[number] {
  const mark = markOf(document, sent, planSteps)
  const sentence = plainSentence(document.sentence)
  return {
    key: document.id,
    label: titleIn(document.title, planName),
    ...(sentence ? { detail: sentence } : {}),
    ...(mark ? { place: mark.words } : {}),
    seat: `takes ${document.minutes} min`,
    value: whenWords(document.at, now),
    // the page, not the peek, and the page knows that Back leads here
    href: navTarget(linkOptions({ to: '/artifacts/$id', params: { id: document.id }, state: { fromLibrary: true } })),
    data: { 'data-peek': 'off', 'data-document': document.id, ...(mark ? { 'data-mark': mark.words } : {}) },
  }
}

export function DocumentRows({
  documents,
  sent,
  planSteps = null,
  planName = null,
  now,
  label = 'Documents',
}: {
  documents: readonly LibraryDocument[]
  sent: ReadonlyMap<string, number>
  planSteps?: number | null
  planName?: string | null
  now: number
  label?: string
}) {
  return (
    <RowList
      size={48}
      label={label}
      items={documents.map((document) =>
        rowOf(document, { sent: sent.get(document.id) ?? 0, planSteps, planName, now }),
      )}
    />
  )
}

export function PlanName({ group }: { group: LibraryPlan }) {
  if (!group.plan) return null
  return (
    <Link to="/projects/$name/plan" params={{ name: projectOfPlan(group.plan) }} className={ROW_FOCUS}>
      {group.name ?? group.plan}
    </Link>
  )
}

/** A plan's name, product and state at the left, its documents at the right; on a phone the name stands above them. */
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
  const facts = group ? [group.product, planStateWords(group)].filter(Boolean).join(' · ') : ''
  return (
    <div className="grid min-w-0 gap-x-6 border-t py-1 @regular:grid-cols-4" data-plan={group?.plan ?? ''}>
      <div className="min-w-0 pt-2">
        <p className="font-semibold wrap-anywhere">{name}</p>
        {facts ? <p className="text-sm text-muted-foreground">{facts}</p> : null}
      </div>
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
