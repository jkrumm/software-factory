import { type Matter, YOURS_GROUPS, type YoursModel } from '@software-factory/contract'
import { Link } from '@tanstack/react-router'
import { useFormat } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { DividedItem, DividedList, Section } from 'basalt-ui/page'
import { Lozenge } from '@/components/kit'
import { yoursControls } from '@/lib/filters'
import { endsSoon, GROUP_TITLE, intakeWords, matterLine, sittingWords } from '@/lib/yours'

const FOOT_LINK =
  'w-fit rounded-sm underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50'

/**
 * His list: the read's sentence, then one part per group with a row per matter, the minutes at the right. `readAt` is set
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
        const summary = group === 'macbook' ? sittingWords(own) : null
        return (
          <Section key={group} title={GROUP_TITLE[group]} {...(summary === null ? {} : { summary })}>
            <DividedList padding="none">
              {own.map((matter) => (
                <DividedItem key={matter.id}>
                  <Row matter={matter} open={openId !== undefined && matter.ids.includes(openId)} now={now} />
                </DividedItem>
              ))}
            </DividedList>
          </Section>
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

/** A matter: the act, one line, an end within a day in amber with its time, the minutes at the right. */
function Row({ matter, open, now }: { matter: Matter; open: boolean; now: number }) {
  const f = useFormat()
  return (
    <Link
      to="/yours"
      search={yoursControls.field.item.link(matter.id).search}
      data-keynav=""
      aria-current={open ? 'page' : undefined}
      className={cn(
        'flex min-h-11 gap-4 rounded-md px-2 py-3 outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
        open ? 'bg-accent' : 'hover:bg-accent',
      )}
    >
      <span className="grid min-w-0 flex-1 gap-1">
        <span className="font-medium wrap-anywhere">{matter.act}</span>
        <span className="line-clamp-2 text-sm text-muted-foreground">{matterLine(matter)}</span>
        {matter.endsAt !== null && endsSoon(matter, now) ? (
          <span>
            <Lozenge tone="warn">{`Ends ${f.time(new Date(matter.endsAt))}`}</Lozenge>
          </span>
        ) : null}
      </span>
      <span className="shrink-0 text-sm text-muted-foreground tabular-nums">
        {matter.minutes === null ? 'no time' : `${matter.minutes} min`}
      </span>
    </Link>
  )
}

/** The largest line of the page. */
function Sentence({ words, old }: { words: string; old: boolean }) {
  return (
    <p
      className={cn('text-2xl font-semibold tracking-tight text-balance', old && 'text-muted-foreground')}
      data-testid="yours-sentence"
    >
      {words.replace(/(\d+) /g, '$1\u00a0')}
    </p>
  )
}
