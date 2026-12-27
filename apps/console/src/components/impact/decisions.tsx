import { DividedItem, DividedList, Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { CaretDownIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { Lozenge } from '@/components/kit/lozenge'
import type { DecisionLine } from '@/lib/impact'

const SHOWN = 6

/** What came of the decisions: date, his words, each figure with its verdict; what is still to be read stands on top. */
export function Decisions({ lines, noFigure }: { lines: readonly DecisionLine[]; noFigure: string | null }) {
  const [all, setAll] = useState(false)
  const shown = all ? lines : lines.slice(0, SHOWN)
  return (
    <Section title="What came of your decisions">
      <div data-testid="impact-decisions" className="@container grid min-w-0 gap-2">
        {lines.length === 0 ? (
          <p className="text-sm text-muted-foreground">No decision with a figure in these 90 days.</p>
        ) : (
          <DividedList label="Decisions">
            {shown.map((line) => (
              <DividedItem key={line.key} className="flex min-w-0 flex-col gap-1 @regular:flex-row @regular:gap-3">
                <span className="w-18 shrink-0 text-sm text-muted-foreground tabular-nums">{line.date}</span>
                <div className="grid min-w-0 flex-1 gap-1">
                  <p className="line-clamp-2 min-w-0 wrap-anywhere">{line.words}</p>
                  {line.figures.map((figure) => (
                    <p key={figure.key} className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
                      <Lozenge tone={figure.tone}>{figure.verdict}</Lozenge>
                      <span className="min-w-0 text-muted-foreground wrap-anywhere">{figure.text}</span>
                    </p>
                  ))}
                </div>
              </DividedItem>
            ))}
          </DividedList>
        )}
        {lines.length > shown.length ? (
          <Button size="sm" variant="ghost" className="justify-self-start" onClick={() => setAll(true)}>
            <CaretDownIcon aria-hidden />
            Show all {lines.length}
          </Button>
        ) : null}
        {noFigure === null ? null : <p className="text-sm text-muted-foreground">{noFigure}</p>}
      </div>
    </Section>
  )
}
