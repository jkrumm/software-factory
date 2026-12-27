import type { AtWorkAgent, ThreadAgentState, ThreadView } from '@software-factory/contract'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { DividedItem, DividedList, QueryState } from 'basalt-ui/page'
import { Status } from 'basalt-ui/ui/status'
import { STATION_NAMES } from '@/lib/at-work'
import { format } from '@/lib/format'
import { plainLine } from '@/lib/talk'
import { atWorkQuery } from '@/queries/now'
import { useStory } from '@/queries/story'

const STATE_WORDS: Record<ThreadAgentState, string> = {
  starting: 'Starting',
  working: 'In work',
  helpers: 'Waits for its helpers',
  resting: 'Resting',
  error: 'Its model had an error',
}

const clock = (at: Date): string => format.time(at, { hour: '2-digit', minute: '2-digit' })

const since = (at: string | null): string => {
  if (!at) return ''
  const then = new Date(at)
  const today = format.date(then) === format.date(new Date())
  return today ? ` since ${clock(then)}` : ` since ${format.date(then, 'day')}, ${clock(then)}`
}

/** One agent: its title, the last sentence it said, and where it stands. The row opens its page. */
function Row({ agent, title, step, atWork }: { agent: string; title: string; step: string; atWork: boolean }) {
  const story = useStory(agent, atWork)
  const said = story.data?.entries.findLast((entry) => entry.kind === 'sentence')?.text
  return (
    <Link to="/agents/$id" params={{ id: agent }} className="flex min-w-0 flex-col gap-1" data-testid="chat-agent">
      <span className="min-w-0 font-medium wrap-anywhere">{title}</span>
      {said ? <span className="line-clamp-2 text-sm text-muted-foreground">{plainLine(said)}</span> : null}
      {story.isError ? <span className="text-sm text-muted-foreground">What it said could not be read.</span> : null}
      <Status tone={atWork ? 'good' : 'neutral'}>{step}</Status>
    </Link>
  )
}

/** Those that build for the chat's plans, the longest at its step first. */
const builders = (agents: readonly AtWorkAgent[], plans: ReadonlySet<string>): AtWorkAgent[] =>
  agents
    .filter((one) => one.plan !== null && plans.has(one.plan))
    .toSorted((a, b) => (a.since ?? '9').localeCompare(b.since ?? '9'))

/** The Agents tab of a chat: its own agent, those that build for its plans, and the ones before. */
export function AgentsTab({ chat }: { chat: ThreadView }) {
  const work = useQuery(atWorkQuery)
  const own = chat.agent
  const building = builders(work.data?.agents ?? [], new Set(chat.plans.map((one) => one.plan)))
  const before = chat.renewals.toReversed()
  return (
    <div className="flex min-w-0 max-w-prose flex-col gap-4" data-testid="agents-tab" data-shot="agents-tab">
      <DividedList label="Agents at work">
        <DividedItem>
          {own ? (
            <Row
              agent={own.session}
              title="This chat's agent"
              step={`${STATE_WORDS[own.state]}${since(own.since)}`}
              atWork={own.state !== 'resting'}
            />
          ) : (
            <p className="text-sm text-muted-foreground">No agent is at work here. Your next message starts one.</p>
          )}
        </DividedItem>
        {building.map((one) => {
          const step = `${STATION_NAMES[one.station]}${since(one.since)}`
          return (
            <DividedItem key={one.issue}>
              {one.agent ? (
                <Row agent={one.agent} title={one.title} step={step} atWork />
              ) : (
                <div className="flex min-w-0 flex-col gap-1" data-testid="chat-agent">
                  <span className="min-w-0 wrap-anywhere">{one.title}</span>
                  <span className="text-sm text-muted-foreground tabular-nums">{step}</span>
                </div>
              )}
            </DividedItem>
          )
        })}
      </DividedList>
      {work.error ? (
        <QueryState
          label="the agents that build"
          phase={{ tag: 'error', message: work.error.message, retry: () => void work.refetch() }}
        />
      ) : null}
      {before.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-sm text-muted-foreground">Before this one</p>
          <DividedList label="Agents before this one" padding="compact">
            {before.map((one) => (
              <DividedItem key={one.id} className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
                <span className="min-w-0 wrap-anywhere" data-testid="chat-agent-before">
                  {one.reason}
                </span>
                <span className="text-sm text-muted-foreground tabular-nums">
                  until {format.date(new Date(one.at), 'day')}, {clock(new Date(one.at))}
                </span>
              </DividedItem>
            ))}
          </DividedList>
          {chat.more ? (
            <p className="text-sm text-muted-foreground">Older ones show once you scroll back in the talk.</p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
