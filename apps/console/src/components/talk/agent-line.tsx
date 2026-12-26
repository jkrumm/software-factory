import type { ThreadView } from '@software-factory/contract'
import { useNow } from 'basalt-ui'
import { agentWords, withoutMark } from '@/lib/talk'
import { useStory } from '@/queries/story'

type Open = { storedAt: string; takenAt: string | null; heldWhy: string | null }

/** The agent's newest sentence about the open message, else nothing to show yet. */
function Sentence({ session, since, fallback }: { session: string; since: string; fallback: string }) {
  const last = useStory(session, true).data?.lastSentence
  const said = last && last.at >= since ? withoutMark(last.text).trim() : ''
  return <>{said === '' ? fallback : said}</>
}

/** The line over the box: after Send there is never an empty place. */
export function AgentLine({
  agent,
  open,
  unreachable,
}: {
  agent: ThreadView['agent']
  open: Open | null
  unreachable: boolean
}) {
  const now = useNow(1_000)
  const words = unreachable
    ? 'The factory does not answer. What you write is kept and sent.'
    : agentWords({ agent, open, now })
  return (
    <p className="line-clamp-3 min-h-5 text-sm text-muted-foreground" aria-live="polite" data-testid="talk-line">
      {words === null ? null : open && agent && !unreachable ? (
        <Sentence session={agent.session} since={open.storedAt} fallback={words} />
      ) : (
        words
      )}
    </p>
  )
}
