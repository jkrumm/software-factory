import type { ShippedLine } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { ArrowClockwiseIcon, ArrowSquareOutIcon } from '@phosphor-icons/react'
import { useNow } from 'basalt-ui'
import { DividedItem } from 'basalt-ui/page'
import { Button, buttonVariants } from 'basalt-ui/ui/button'
import { cn } from 'basalt-ui/core/cn'
import { Status } from 'basalt-ui/ui/status'
import { useState } from 'react'
import { Ago } from '@/components/issue/ago'
import { webAddress } from '@/lib/shipped'

/** The picture small, at full width where the list is narrow; a click opens the change, as its title does. */
function Picture({ number, title }: { number: string; title: string }) {
  const [failed, setFailed] = useState(false)
  if (failed)
    return (
      <div className="flex shrink-0 flex-col items-start gap-1 text-sm text-muted-foreground @regular:w-40">
        <Status tone="bad">The picture could not be read.</Status>
        {/* a new <img> asks again */}
        <Button variant="ghost" size="sm" onClick={() => setFailed(false)}>
          <ArrowClockwiseIcon aria-hidden />
          Retry
        </Button>
      </div>
    )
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
/** `whole`: the title is never cut, for a list that is read rather than scanned. */
export function Line({ line, whole = false }: { line: ShippedLine; whole?: boolean }) {
  const now = useNow(60_000)
  const number = line.issue.replace('issue_', '')
  const address = webAddress(line.look)
  return (
    <DividedItem className="flex min-w-0 flex-col gap-2 @regular:flex-row @regular:items-center @regular:gap-4">
      {line.picture ? <Picture number={number} title={line.title} /> : null}
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {/* one line on the phone, where a press opens the change with its whole title */}
          <Link
            to="/issues/$id"
            params={{ id: number }}
            data-keynav
            className={cn(
              'min-h-6 pointer-coarse:min-h-11 rounded-sm font-medium wrap-anywhere focus-ring hover:underline',
              !whole && 'truncate @regular:whitespace-normal',
            )}
          >
            {line.title}
          </Link>
          <p className="truncate text-xs text-muted-foreground">
            {[line.product, line.plan].filter(Boolean).join(' · ')} · <Ago iso={line.at} now={now} />
          </p>
        </div>
        {address ? (
          <a
            href={address}
            target="_blank"
            rel="noreferrer"
            aria-label={`Look at ${line.title}`}
            className={`${buttonVariants({ variant: 'ghost', size: 'sm' })} shrink-0`}
          >
            <ArrowSquareOutIcon aria-hidden />
            Look
          </a>
        ) : null}
      </div>
    </DividedItem>
  )
}
