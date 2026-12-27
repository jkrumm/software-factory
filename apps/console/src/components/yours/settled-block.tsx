import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import type { SettledModel } from '@software-factory/contract'
import { Part } from '@/components/overview/part'
import { BLOCK_LINES } from '@/lib/settled'
import type { Reading } from '@/lib/sealed'
import { type Done, SettledRows } from './settled.tsx'

/** "Settled without you" in the Overview's right column: four lines and "n more"; with nothing, one line. */
export function SettledBlock({ reading }: { reading: Reading<SettledModel> }) {
  const [done, setDone] = useState<ReadonlyMap<string, Done>>(new Map())
  return (
    <Part name="settled" reading={reading} height={200} className="flex flex-col gap-2 text-sm">
      {({ entries, omitted }) => {
        if (entries.length === 0) return <p className="text-muted-foreground">Nothing was settled for you.</p>
        const more = entries.length + omitted - BLOCK_LINES
        return (
          <>
            <SettledRows
              entries={entries.slice(0, BLOCK_LINES)}
              done={done}
              onDone={(one) => setDone((prior) => new Map(prior).set(one.entry.id, one))}
            />
            {more > 0 ? (
              <Link
                to="/yours"
                hash="settled"
                className="inline-flex min-h-6 w-fit items-center rounded-sm text-muted-foreground underline underline-offset-4 focus-ring pointer-coarse:min-h-11"
              >
                {more} more
              </Link>
            ) : null}
          </>
        )
      }}
    </Part>
  )
}
