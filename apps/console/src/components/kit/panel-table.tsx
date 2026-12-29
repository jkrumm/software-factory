import { Card } from 'basalt-ui/ui/card'
import { ScrollArea } from 'basalt-ui/ui/scroll-area'
import { Table, TableBody, TableHead, TableHeader, TableRow } from 'basalt-ui/ui/table'
import type { ReactNode } from 'react'

/** A panel holding one table: its name for screen readers, the column heads (the first reads left, the rest right) and the body rows. */
export function PanelTable({
  caption,
  heads,
  left = [],
  wrap = false,
  children,
}: {
  caption: string
  heads: ReactNode[]
  /** the indexes of the heads after the first that read left */
  left?: number[]
  /** a table of sentences wraps to its width; the others keep their columns and scroll sideways */
  wrap?: boolean
  children: ReactNode
}) {
  const table = (
    <Table aria-label={caption}>
      <TableHeader>
        <TableRow>
          {heads.map((head, i) => (
            <TableHead key={i} scope="col" numeric={i > 0 && !left.includes(i)}>
              {head}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>{children}</TableBody>
    </Table>
  )
  return <Card>{wrap ? table : <ScrollArea orientation="horizontal">{table}</ScrollArea>}</Card>
}
