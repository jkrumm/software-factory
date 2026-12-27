import type { ShippedLine } from '@software-factory/contract'
import { DividedList, Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { CaretDownIcon, XIcon } from '@phosphor-icons/react'
import { Line } from '@/components/shipped/line'
import { count } from '@/lib/impact'

/** The changes of one part of the bar, the pictured ones first. */
export function PartChanges({
  title,
  total,
  lines,
  more,
  busy,
  onClose,
}: {
  title: string
  total: number
  lines: readonly ShippedLine[]
  more: (() => void) | null
  busy: boolean
  onClose: () => void
}) {
  return (
    <Section title={title} summary={count(total)}>
      <div data-testid="impact-changes" className="@container grid min-w-0 gap-2">
        <Button size="sm" variant="ghost" className="justify-self-start" onClick={onClose}>
          <XIcon aria-hidden />
          Close
        </Button>
        <DividedList label={title}>
          {lines.map((line) => (
            <Line key={line.issue} line={line} />
          ))}
        </DividedList>
        {more === null ? null : (
          <Button size="sm" className="justify-self-start" disabled={busy} onClick={more}>
            <CaretDownIcon aria-hidden />
            Show more
          </Button>
        )}
      </div>
    </Section>
  )
}
