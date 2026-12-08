// oxlint-disable-next-line basalt/import-boundary -- Pele draws this diagram as scripts/diagram.ts draws an artifact's, and `.pele` colours it from the tokens
import { render } from 'pele'
import type { Exhibit } from '@software-factory/contract'
import { cn } from 'basalt-ui/core/cn'
import { CardGrid } from 'basalt-ui/page'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from 'basalt-ui/ui/table'
import { Labelled } from './headings'

/**
 * A Mermaid figure drawn by Pele, the renderer `apps/console/scripts/diagram.ts` uses for an artifact; its variables follow the
 * tokens (the `.pele` rule in `styles/`), so the theme re-colours it. The source comes from a lead and Pele escapes its labels;
 * the drawing is still refused when it holds anything that runs, and the source is shown instead.
 */
const RUNS = /<script|<foreignObject|<iframe|<object|<embed|\son[a-z]+\s*=|javascript:|data:text\/html/i

function drawn(mermaid: string): string | null {
  try {
    const svg = render(mermaid).svg.replace(/^<svg xmlns="[^"]*"/, '<svg')
    return RUNS.test(svg) ? null : svg
  } catch {
    return null
  }
}

const PANEL = 'grid content-start gap-2 rounded-xl bg-muted/40 p-4'
const LABEL = 'text-xs font-medium tracking-wide text-muted-foreground uppercase'

function Lines({ label, lines }: { label: string; lines: readonly string[] }) {
  return (
    <Labelled label={label} className={PANEL}>
      <ul className="grid gap-1 text-sm">
        {lines.map((line) => (
          <li key={line} className="wrap-anywhere">
            {line}
          </li>
        ))}
      </ul>
    </Labelled>
  )
}

/**
 * The change shown, not narrated: before and after, one picture per option, a diagram, a table or numbers. The same figure
 * is on the card, in the Spec's comparison and in the kit.
 */
export function ExhibitFigure({ exhibit, className }: { exhibit: Exhibit; className?: string }) {
  switch (exhibit.kind) {
    case 'before_after':
      return (
        <div data-exhibit="before_after" className={className}>
          <CardGrid>
            <Lines label="Today" lines={exhibit.today} />
            <Lines label="After" lines={exhibit.after} />
          </CardGrid>
        </div>
      )
    case 'pictures':
      return (
        <div data-exhibit="pictures" className={className}>
          <CardGrid>
            {exhibit.pictures.map((picture) => (
              <figure key={picture.option} className="grid gap-1.5">
                <img
                  src={picture.image}
                  alt={picture.option}
                  loading="lazy"
                  className="aspect-4/3 w-full rounded-xl bg-muted/40 object-cover object-top"
                />
                <figcaption className="text-sm font-medium">{picture.option}</figcaption>
              </figure>
            ))}
          </CardGrid>
        </div>
      )
    case 'diagram': {
      const svg = drawn(exhibit.mermaid)
      return (
        <figure data-exhibit="diagram" className={cn('grid gap-1.5', className)}>
          {svg === null ? (
            <div className="rounded-xl bg-muted/40">
              <ScrollArea aria-label="Diagram source" className="max-h-64">
                <pre className="p-4 text-xs whitespace-pre-wrap">{exhibit.mermaid}</pre>
              </ScrollArea>
            </div>
          ) : (
            <div
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- the drawing is inline SVG so the page's tokens colour it; an img element takes no style from the page
              role="img"
              aria-label={exhibit.caption}
              className="pele rounded-xl bg-muted/40 p-4 [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-w-full"
              // oxlint-disable-next-line basalt/untrusted-markdown -- an SVG, not text: Pele escapes the lead's labels and `drawn` refuses one that holds anything that runs
              dangerouslySetInnerHTML={{ __html: svg }}
            />
          )}
          <figcaption className="text-sm text-muted-foreground">{exhibit.caption}</figcaption>
        </figure>
      )
    }
    case 'table':
      return (
        <div data-exhibit="table" className={className}>
          <ScrollArea orientation="horizontal" aria-label="Options against the criteria">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>
                    <span className="sr-only">Option</span>
                  </TableHead>
                  {exhibit.criteria.map((criterion) => (
                    <TableHead key={criterion}>{criterion}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {/* oxlint-disable-next-line basalt/primitive-bypass -- the few rows a lead wrote into the exhibit, one per option: fixed content with nothing to sort or page */}
                {exhibit.rows.map((row) => (
                  <TableRow key={row.option}>
                    <TableHead scope="row">
                      <span className="text-sm font-semibold text-foreground">{row.option}</span>
                    </TableHead>
                    {row.cells.map((cell, index) => (
                      <TableCell key={exhibit.criteria[index] ?? index}>{cell}</TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </ScrollArea>
        </div>
      )
    case 'numbers':
      return (
        // oxlint-disable-next-line basalt/primitive-bypass -- a tinted tile a figure with its value large; Facts draws no tile and StatGroup wants a base each figure is read against, which an exhibit has not; upstream:5798
        <dl data-exhibit="numbers" className={cn('flex flex-wrap gap-3', className)}>
          {exhibit.figures.map((figure) => (
            <div key={figure.label} className={cn(PANEL, 'min-w-0 flex-1 basis-40')}>
              <dt className={LABEL}>{figure.label}</dt>
              <dd className="flex items-baseline gap-1.5">
                <span className="font-heading text-2xl font-semibold tabular-nums">{figure.value}</span>
                <span className="text-sm text-muted-foreground">{figure.unit}</span>
              </dd>
            </div>
          ))}
        </dl>
      )
  }
}
