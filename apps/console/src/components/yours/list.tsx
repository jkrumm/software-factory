import { type Matter, YOURS_GROUPS, type YoursModel } from '@software-factory/contract'
import { Link, linkOptions } from '@tanstack/react-router'
import { useFormat } from 'basalt-ui'
import { RowList, type RowListProps } from 'basalt-ui/cards'
import { cn } from 'basalt-ui/core/cn'
import { navTarget } from 'basalt-ui/router'
import { yoursControls } from '@/lib/filters'
import { endsSoon, GROUP_TITLE, intakeWords, matterLine, minutesOfGroup } from '@/lib/yours'

type RowListItem = RowListProps['items'][number]

const FOOT_LINK =
  'w-fit rounded-sm underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50'

/**
 * His list: the read's sentence, then one card per group with a row per matter, the minutes at the right. `readAt` is set
 * while the last read failed: the list stays, with its time, and what is counted turns grey, as it does while the
 * factory cannot check (`blindSince`).
 */
export function YoursList({
  yours,
  openId,
  readAt,
  now,
}: {
  yours: YoursModel
  openId: string | undefined
  readAt: number | null
  now: number
}) {
  const f = useFormat()
  const { head, matters, blindSince, intake } = yours
  const old = readAt !== null || blindSince !== null

  if (head.count === 0 && !old) return <Sentence words={`${head.sentence}.`} old={false} />

  const row = (matter: Matter): RowListItem => ({
    key: matter.id,
    label: matter.act,
    labelLines: 'all',
    detail: matterLine(matter),
    detailLines: 2,
    ...(matter.minutes === null ? {} : { value: `${matter.minutes} min` }),
    ...(matter.endsAt !== null && endsSoon(matter, now)
      ? { status: { tone: 'warn' as const, label: `Ends ${f.time(new Date(matter.endsAt))}` } }
      : {}),
    href: navTarget(linkOptions({ to: '/yours', search: yoursControls.field.item.link(matter.id).search })),
  })

  return (
    <div className="flex min-w-0 max-w-3xl flex-col gap-4" data-testid="yours-list">
      {blindSince !== null ? (
        <p className="text-sm text-muted-foreground">I cannot check these since {f.time(new Date(blindSince))}</p>
      ) : null}
      {readAt !== null ? <p className="text-sm text-muted-foreground">Read at {f.time(new Date(readAt))}</p> : null}
      <Sentence words={head.count === 0 ? `${head.sentence}.` : head.sentence} old={old} />
      {YOURS_GROUPS.map((group) => {
        const own = matters.filter((matter) => matter.group === group)
        if (own.length === 0) return null
        const minutes = group === 'macbook' ? minutesOfGroup(own) : null
        const active = own.find((matter) => openId !== undefined && matter.ids.includes(openId))
        return (
          <RowList
            key={group}
            title={GROUP_TITLE[group]}
            {...(minutes === null ? {} : { subtitle: `${minutes} min` })}
            lines={2}
            separator="hairline"
            bodyRows={own.length}
            active={active?.id ?? null}
            items={own.map(row)}
          />
        )
      })}
      <div className="flex flex-col gap-2 text-sm text-muted-foreground">
        {intake > 0 ? (
          <Link to="/needs-you" className={FOOT_LINK}>
            {intakeWords(intake)}
          </Link>
        ) : null}
        <Link to="/needs-you" className={FOOT_LINK}>
          The page before this one
        </Link>
      </div>
    </div>
  )
}

/** The largest line of the page. */
function Sentence({ words, old }: { words: string; old: boolean }) {
  return (
    <p
      className={cn('text-2xl font-semibold tracking-tight text-balance', old && 'text-muted-foreground')}
      data-testid="yours-sentence"
    >
      {words}
    </p>
  )
}
