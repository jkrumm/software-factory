import { cn } from 'basalt-ui/core/cn'
import { Heading } from 'basalt-ui/page'
import { Part } from '@/components/overview/part'
import type { Headline } from '@/lib/now'
import type { Reading } from '@/lib/sealed'

/** The largest words of the page: what holds the factory back with its proof, or what came out and what is at work. */
export function Sentence({ reading }: { reading: Reading<Headline> }) {
  return (
    <div data-testid="overview-sentence" className="min-w-0">
      <Part name="sentence" reading={reading} height={40} className="flex flex-col gap-1">
        {({ title, proof }, { old }) => (
          <>
            <Heading level={1} size="headline">
              <span className={cn('text-display text-balance', old && 'text-muted-foreground')}>{title}</span>
            </Heading>
            {proof === null ? null : <p className="text-sm text-muted-foreground tabular-nums">{proof}</p>}
          </>
        )}
      </Part>
    </div>
  )
}
