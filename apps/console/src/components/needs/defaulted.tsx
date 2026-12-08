import type { NeedDefaulted } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { Card } from 'basalt-ui/ui/card'
import { issueNumber } from '@/lib/needs'
import { GroupHeading } from './headings'

const LINK =
  'rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50'

/** The defaults the factory took on a gate of an open Issue: nothing is asked, but each can be overruled. */
export function DefaultedList({ lines }: { lines: readonly NeedDefaulted[] }) {
  if (lines.length === 0) return null
  return (
    <section aria-labelledby="needs-defaulted" className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
      <GroupHeading id="needs-defaulted" label="Taken by default" count={lines.length} hint="gate" />
      <Card flush>
        {/* oxlint-disable-next-line basalt/primitive-bypass -- a question and its answer wrap over as many lines as they need; RowList cuts each row's words to one line; upstream:5791 */}
        <ul className="divide-y px-3">
          {lines.map((line) => (
            <li key={line.id} className="flex min-w-0 flex-col gap-0.5 py-2.5">
              <Link
                to="/issues/$id"
                params={{ id: issueNumber(line.issue) }}
                className={`${LINK} min-w-0 truncate text-sm font-medium`}
              >
                {line.question}
              </Link>
              <p className="text-sm wrap-anywhere text-muted-foreground">
                {line.answer} ({line.id})
              </p>
            </li>
          ))}
        </ul>
      </Card>
    </section>
  )
}
