import type { LibraryDocument, LibraryPlan } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { Status } from 'basalt-ui/ui/status'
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
function DocumentRow({
  document,
  sent,
  planSteps,
  planName,
  now,
}: {
  document: LibraryDocument
  /** his comments on it without an answer */
  sent: number
  planSteps: number | null
  planName: string | null
  now: number
}) {
  const mark = markOf(document, sent, planSteps)
  const when = whenWords(document.at, now)
  const sentence = plainSentence(document.sentence)
  const badge = mark ? (
    <span className="text-sm" data-mark={mark.words}>
      <Status tone={mark.tone === 'act' ? 'warn' : 'accent'}>{mark.words}</Status>
    </span>
  ) : null
  return (
    <li className="relative flex min-h-11 min-w-0 items-baseline gap-x-4 rounded-md py-1.5 hover:bg-accent">
      <div className="min-w-0 flex-1">
        <p className="line-clamp-1 font-medium wrap-anywhere @regular:line-clamp-none">
          <DocumentLink id={document.id}>{titleIn(document.title, planName)}</DocumentLink>
        </p>
        {sentence ? (
          <p className="line-clamp-2 text-sm text-muted-foreground wrap-anywhere @regular:line-clamp-1">{sentence}</p>
        ) : null}
        <p className="flex flex-wrap items-baseline gap-x-3 text-sm text-muted-foreground tabular-nums @regular:hidden">
          <span>
            {when} · {document.minutes} min
          </span>
          {badge}
        </p>
      </div>
      {badge ? <span className="hidden shrink-0 @regular:block">{badge}</span> : null}
      <div className="hidden min-w-24 shrink-0 text-right text-sm text-muted-foreground tabular-nums @regular:block">
        <span className="block">{when}</span>
        <span className="block">{document.minutes} min</span>
      </div>
    </li>
  )
}

export function DocumentRows({
  documents,
  sent,
  planSteps = null,
  planName = null,
  now,
}: {
  documents: readonly LibraryDocument[]
  sent: ReadonlyMap<string, number>
  planSteps?: number | null
  planName?: string | null
  now: number
}) {
  return (
    <ul className="min-w-0">
      {documents.map((document) => (
        <DocumentRow
          key={document.id}
          document={document}
          sent={sent.get(document.id) ?? 0}
          planSteps={planSteps}
          planName={planName}
          now={now}
        />
      ))}
    </ul>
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
          now={now}
        />
      </div>
    </div>
  )
}
