import { RowList } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { ClockIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { useFormat } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { usePhone } from 'basalt-ui/page'
import { Part } from '@/components/overview/part'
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
            <RowList
              size={72}
              items={lines.map((line) => ({
                key: line.id,
                label: line.act,
                // what he has to do is never cut: two lines, the second may be
                labelLines: 2,
                detail: line.ends === null ? line.line : `Ends ${f.time(new Date(line.ends))} · ${line.line}`,
                // an end within a day is what asks for him now
                ...(line.ends === null || old ? {} : { sign: { icon: ClockIcon, label: 'Ends soon', tone: 'warn' } }),
                value: line.time === 'no time' ? line.time : `takes ${line.time}`,
                href: navTarget(to(line.id)),
              }))}
            />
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
