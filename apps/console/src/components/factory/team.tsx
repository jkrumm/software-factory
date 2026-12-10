import { cn } from 'basalt-ui/core/cn'
import { shotState } from 'basalt-ui/data'
import { Status } from 'basalt-ui/ui/status'
import { ListCard } from '@/components/pulse/list-card'
import { type TeamRow, teamRows } from '@/lib/team-page'
import { useTeam } from '@/queries/team'

/** One member: its lamp and name, what holds it, and the whole line of its last shift. */
function Member({ row }: { row: TeamRow }) {
  const aside = [row.state, row.ended, row.budget].filter(Boolean).join(' · ')
  return (
    <li data-testid="team-line" className="flex min-w-0 flex-col gap-0.5 px-2 py-1">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2">
        <Status tone={row.live ? 'good' : 'neutral'}>{row.name}</Status>
        {aside ? <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{aside}</span> : null}
      </div>
      <p className={cn('pl-3.5 text-sm break-words', row.quiet && 'text-muted-foreground')}>{row.line}</p>
    </li>
  )
}

/** The standing team, one line each: what its last shift ended on. */
export function TeamSection({ now }: { now: number }) {
  const query = shotState(useTeam())
  const rows = query.data ? teamRows(query.data, now) : []
  return (
    <ListCard
      name="factory-team"
      title="Team"
      label="the team"
      info="Each standing member and the line its last shift ended on. The lamp is lit only while a shift runs, a grey line ended with nothing done, and the week's spend shows past 80 % of its budget."
      query={query}
      empty={rows.length === 0}
      cause="The server names no team member."
      height={200}
    >
      <ul className="flex flex-col">
        {rows.map((row) => (
          <Member key={row.member} row={row} />
        ))}
      </ul>
    </ListCard>
  )
}
