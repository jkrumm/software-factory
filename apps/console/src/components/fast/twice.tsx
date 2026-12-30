import { Link } from '@tanstack/react-router'
import type { FixPair } from '@software-factory/contract'
import { cn } from 'basalt-ui/core/cn'
import { StatCell } from 'basalt-ui/cards'
import { EmptyState, DividedItem, DividedList, Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { CaretDownIcon, CaretRightIcon } from '@phosphor-icons/react'
import type { Twice } from '@/lib/impact'

const PAIRS_SHOWN = 10

function IssueLink({ id, title }: { id: string; title: string }) {
  return (
    <Link
      to="/issues/$id"
      params={{ id: id.replace('issue_', '') }}
      className="min-w-0 rounded-sm wrap-anywhere focus-ring hover:underline"
    >
      {title}
    </Link>
  )
}

export function Pairs({ pairs }: { pairs: readonly FixPair[] }) {
  return (
    <ul data-testid="impact-pairs" className="grid gap-2 pb-2 pl-6 text-sm">
      {pairs.slice(0, PAIRS_SHOWN).map((pair) => (
        <li key={pair.issue} className="grid min-w-0">
          <IssueLink id={pair.issue} title={pair.title} />
          <span className="text-muted-foreground">
            fixed by{' '}
            {pair.fix === null ? 'a commit of no Issue' : <IssueLink id={pair.fix} title={pair.fixTitle ?? pair.fix} />}
          </span>
        </li>
      ))}
      {pairs.length === 0 ? (
        <li>
          <EmptyState tier="line" cause="The pairs are older than the newest listed." />
        </li>
      ) : null}
    </ul>
  )
}

/** One share of the changes that needed a fix within three days, against its limit, and the products that carry it. */
export function TwiceSection({
  twice,
  open,
  onOpen,
}: {
  twice: Twice
  open: string
  onOpen: (product: string) => void
}) {
  return (
    <Section title="Had to be done twice">
      <div data-testid="impact-twice" className="grid min-w-0 gap-2">
        <div data-testid="impact-twice-share" className="min-w-0">
          {twice.share === null ? (
            <EmptyState tier="line" cause="No change is three days old yet." />
          ) : (
            <StatCell
              title="Needed a fix"
              value={twice.share}
              {...(twice.over ? { status: { tone: 'warn' as const, label: 'Over the limit' } } : {})}
              sub={twice.limit}
            />
          )}
          {twice.share === null ? null : <p className="text-sm text-muted-foreground tabular-nums">{twice.counted}</p>}
        </div>
        <DividedList label="Products">
          {twice.products.map((product) => (
            <DividedItem key={product.product}>
              <div className="min-w-0">
                <Button
                  variant="ghost"
                  size="sm"
                  className="w-full justify-start"
                  aria-expanded={open === product.product}
                  onClick={() => onOpen(open === product.product ? '' : product.product)}
                >
                  {open === product.product ? <CaretDownIcon aria-hidden /> : <CaretRightIcon aria-hidden />}
                  <span className="min-w-0 flex-1 truncate text-left">{product.product}</span>
                  <span className={cn('tabular-nums', product.over ? 'font-semibold' : 'text-muted-foreground')}>
                    {product.share}
                  </span>
                </Button>
                {open === product.product ? <Pairs pairs={product.pairs} /> : null}
              </div>
            </DividedItem>
          ))}
        </DividedList>
      </div>
    </Section>
  )
}
