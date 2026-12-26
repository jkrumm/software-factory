import { Link } from '@tanstack/react-router'
import { cn } from 'basalt-ui/core/cn'
import { DividedItem, DividedList } from 'basalt-ui/page'
import { Part } from '@/components/overview/part'
import { ROW_LINK } from '@/components/pulse/list-card'
import { yoursControls } from '@/lib/filters'
import type { Yours as YoursModel } from '@/lib/now'
import type { Reading } from '@/lib/sealed'

/** The first of his matters with their minutes, in the order of his own page, which holds the rest. */
export function Yours({ reading }: { reading: Reading<YoursModel> }) {
  return (
    <Part name="yours" reading={reading} height={160} className="flex flex-col gap-3 text-sm">
      {({ sentence, lines, more }) =>
        lines.length === 0 ? (
          <p className="text-muted-foreground">{sentence}</p>
        ) : (
          <>
            <DividedList label="Yours" ordered padding="compact">
              {lines.map((line) => (
                <DividedItem key={line.id} className="relative flex min-w-0 items-baseline gap-2">
                  <span className="min-w-0 grow">
                    <Link
                      to="/yours"
                      search={yoursControls.field.item.link(line.id).search}
                      data-keynav=""
                      className={cn(ROW_LINK, 'after:-inset-x-2')}
                    >
                      <span className="line-clamp-2">{line.act}</span>
                    </Link>
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{line.time}</span>
                </DividedItem>
              ))}
            </DividedList>
            {more === null ? null : (
              <Link
                to="/yours"
                className="inline-flex min-h-6 items-center self-start rounded-sm underline underline-offset-4 focus-ring"
              >
                {more}
              </Link>
            )}
          </>
        )
      }
    </Part>
  )
}
