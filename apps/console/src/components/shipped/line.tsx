import type { ShippedLine } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { ArrowSquareOutIcon } from '@phosphor-icons/react'
import { useNow } from 'basalt-ui'
import { DividedItem } from 'basalt-ui/page'
import { buttonVariants } from 'basalt-ui/ui/button'
import { useState } from 'react'
import { timeWords } from '@/lib/sealed'
import { webAddress } from '@/lib/shipped'

/** The picture small, at full width where the list is narrow; a click opens the change, as its title does. */
function Picture({ number, title }: { number: string; title: string }) {
  const [failed, setFailed] = useState(false)
  if (failed)
    return <p className="shrink-0 text-sm text-muted-foreground @regular:w-40">The picture could not be read.</p>
  return (
    <Link
      to="/issues/$id"
      params={{ id: number }}
      tabIndex={-1}
      aria-hidden
      className="block w-full shrink-0 @regular:w-40"
    >
      <img
        src={`/v1/issues/${number}/picture`}
        alt={title}
        loading="lazy"
        onError={() => setFailed(true)}
        className="h-auto max-h-64 w-full rounded-md border border-border object-cover object-top @regular:h-24"
      />
    </Link>
  )
}

/** One change: its picture, its title, which opens it in the panel, and the address to look at as a link of its own. */
export function Line({ line }: { line: ShippedLine }) {
  const now = useNow(60_000)
  const number = line.issue.replace('issue_', '')
  const address = webAddress(line.look)
  return (
    <DividedItem className="flex min-w-0 flex-col gap-2 @regular:flex-row @regular:items-center @regular:gap-4">
      {line.picture ? <Picture number={number} title={line.title} /> : null}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Link
          to="/issues/$id"
          params={{ id: number }}
          data-keynav
          className="min-h-6 rounded-sm font-medium focus-ring hover:underline"
        >
          {line.title}
        </Link>
        <p className="text-xs text-muted-foreground tabular-nums">
          {[line.product, line.plan, timeWords(line.at, now)].filter(Boolean).join(' · ')}
        </p>
      </div>
      {address ? (
        <a
          href={address}
          target="_blank"
          rel="noreferrer"
          aria-label={`Look at ${line.title}`}
          className={`${buttonVariants({ variant: 'ghost', size: 'sm' })} self-start @regular:self-center`}
        >
          <ArrowSquareOutIcon aria-hidden />
          Look
        </a>
      ) : null}
    </DividedItem>
  )
}
