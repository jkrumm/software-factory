import { Link } from '@tanstack/react-router'
import { useFormat } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { DividedItem, DividedList, usePhone } from 'basalt-ui/page'
import { Lozenge } from '@/components/kit'
import { Part } from '@/components/overview/part'
import { ROW_LINK } from '@/components/pulse/list-card'
import { drawerLink, pageLink } from '@/components/yours/link'
import type { Yours } from '@/lib/now'
import type { Reading } from '@/lib/sealed'
import { YOURS_LIST } from '@/lib/yours'

const FOOT_LINK =
  'inline-flex min-h-6 items-center rounded-sm underline underline-offset-4 focus-ring pointer-coarse:min-h-11 pointer-coarse:min-w-11'

/**
 * What is his, in the Overview's right column: the read's sentence and at most four matters. A click opens the drawer
 * over the Overview; on a phone it leads to the page.
 */
export function YoursBlock({ reading }: { reading: Reading<Yours> }) {
  const phone = usePhone()
  const f = useFormat()
  const to = (id: string | undefined) => (phone ? pageLink(id ?? '') : drawerLink(id ?? YOURS_LIST))
  return (
    <Part name="yours" reading={reading} height={220} className="flex flex-col gap-3 text-sm">
      {({ sentence, lines, more }, { old }) => (
        <>
          <p className={cn(lines.length === 0 || old ? 'text-muted-foreground' : 'font-medium')}>{sentence}</p>
          {lines.length === 0 ? null : (
            <DividedList label="Yours" ordered padding="compact">
              {lines.map((line) => (
                <DividedItem
                  key={line.id}
                  className="relative flex min-w-0 items-baseline gap-2 pointer-coarse:min-h-11"
                >
                  <span className="grid min-w-0 grow gap-0.5">
                    <Link {...to(line.id)} data-keynav="" className={cn(ROW_LINK, 'after:-inset-x-2')}>
                      <span>{line.act}</span>
                    </Link>
                    <span className="line-clamp-2 text-xs text-muted-foreground">{line.line}</span>
                    {line.ends === null ? null : (
                      <span>
                        <Lozenge tone={old ? 'neutral' : 'warn'}>{`Ends ${f.time(new Date(line.ends))}`}</Lozenge>
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{line.time}</span>
                </DividedItem>
              ))}
            </DividedList>
          )}
          {lines[0] === undefined ? null : (
            <div className="flex flex-wrap justify-between gap-x-4">
              {/* the sitting is dk-yours-sitting's: until then "now" begins with the first matter */}
              <Link {...to(lines[0].id)} className={FOOT_LINK}>
                Do them now
              </Link>
              {more === null ? null : (
                <Link {...to(undefined)} className={cn(FOOT_LINK, 'text-muted-foreground')}>
                  {more}
                </Link>
              )}
            </div>
          )}
        </>
      )}
    </Part>
  )
}
