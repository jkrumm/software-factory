import { useQuery } from '@tanstack/react-query'
import { useNow } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { TONE_TEXT } from '@/components/kit/tone'
import { STATION_NAMES } from '@/lib/at-work'
import { stayOf } from '@/lib/stay'
import { atWorkQuery } from '@/queries/now'

/** A change longer at its station than what it takes there: what has not happened, and what its agent does now. */
export function LongStay({ issue }: { issue: string }) {
  const now = useNow(30_000)
  const agent = useQuery(atWorkQuery).data?.agents.find((one) => one.issue === issue)
  if (!agent || !(agent.long ?? agent.stuck)) return null
  const stay = stayOf(agent, STATION_NAMES[agent.station], now)
  if (!stay) return null
  return (
    <p
      data-testid="long-stay"
      className={cn('text-sm tabular-nums', agent.stuck ? TONE_TEXT.warn : 'text-muted-foreground')}
    >
      {stay.line}. {agent.say.words}
    </p>
  )
}
