import type { ReadIssueDetail, ThreadView } from '@software-factory/contract'
import { useNow } from 'basalt-ui'
import { ControlHome } from 'basalt-ui/controls'
import { EmptyState, Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { Card } from 'basalt-ui/ui/card'
import { Segmented } from 'basalt-ui/ui/segmented'
import { Swatch } from 'basalt-ui/ui/status'
import { useEffect, useRef, useState } from 'react'
import { ClockCounterClockwiseIcon, ListBulletsIcon } from '@phosphor-icons/react'
import { Loading } from '@/components/loading'
import { LAMP } from '@/components/project/parts'
import { agentOver, changedFiles, clockTime, lastSentenceOf, type Present, presentStep } from '@/lib/agent'
import { lengthWords, type StoryEntry, workLines } from '@/lib/work-lines'
import { type Story, useScreenText, useSpans, useStory } from '@/queries/story'
import { LeadFiles } from './changes'
import { WorkLines } from './work-lines'

/** How many of its newest lines the page opens with; the older ones are one press away. */
const SHOWN = 12

type View = 'says' | 'files' | 'screen'

/**
 * A change's agent on the change's page: what it says, the files it changes and its screen; once it ended, what it said
 * and the files it touched. `session` is one attempt's (`lead-<issue>-<attempt>`).
 */
export function AgentPart({
  issue,
  session,
  jump,
}: {
  issue: ReadIssueDetail
  session: string
  /** the address names this attempt: it comes into view once it is read */
  jump?: boolean | undefined
}) {
  const now = useNow(1_000)
  const over = agentOver(issue, session)
  const story = useStory(session, !over)
  const spans = useSpans(issue.id)
  const card = issue.sessions.find((one) => one.id === session)
  const seat = issue.ranOn ?? issue.leadSeat
  const box = useRef<HTMLDivElement>(null)
  const read = story.data !== undefined
  useEffect(() => {
    if (jump && read) box.current?.scrollIntoView({ block: 'start' })
  }, [jump, read])
  if (!card) return null
  if (!story.data)
    return story.error ? (
      <EmptyState tier="line" cause="What its agent said could not be read." />
    ) : (
      <Loading what="the agent" rows={8} />
    )
  const present = over
    ? null
    : presentStep({
        now,
        present: story.data.present,
        heardAt: story.data.heardAt,
        station: spans.data?.station ?? null,
        issue,
        card,
      })
  return (
    <div ref={box} id={`agent-${session}`} className="min-w-0 scroll-mt-16">
      <Shown
        key={session}
        story={story.data}
        session={session}
        over={over}
        present={present}
        seat={seat ? `${seat.tier.charAt(0).toUpperCase()}${seat.tier.slice(1)}, ${seat.effort}` : null}
      />
    </div>
  )
}

function Shown({
  story,
  session,
  over,
  present,
  seat,
}: {
  story: Story
  session: string
  over: boolean
  present: Present | null
  seat: string | null
}) {
  const [view, setView] = useState<View>('says')
  const lines = workLines(story.entries)
  const [named, setNamed] = useState(false)
  // the older lines stay put while new ones arrive under them
  const [hidden, setHidden] = useState(() => Math.max(0, lines.length - SHOWN))
  const files = changedFiles(story.entries)
  const nameable = lines.slice(hidden).some((line) => line.kind === 'between' && line.names.length > 0)
  const closing = over ? (lastSentenceOf(story.entries)?.split(/\n\s*\n/)[0] ?? null) : null
  // an older change's words are dropped: what was not kept is left out, never said as none
  if (over && lines.length === 0 && files.length === 0) return null
  const wordsOnly = over && files.length === 0
  return (
    <Section
      divided
      title={seat ? `Its agent, ${seat}` : 'Its agent'}
      end={
        wordsOnly ? undefined : (
          <ControlHome home="view-mode">
            <Segmented
              size="sm"
              aria-label="What of its agent"
              value={view}
              onValueChange={setView}
              options={[
                { value: 'says', label: 'Says' },
                { value: 'files', label: over ? `Files ${files.length}` : 'Files' },
                ...(over ? [] : [{ value: 'screen' as const, label: 'Screen' }]),
              ]}
            />
          </ControlHome>
        )
      }
    >
      {view === 'says' ? (
        <div className="flex flex-col gap-3 pt-3">
          {closing ? (
            <p data-closing className="max-w-3xl wrap-anywhere">
              {closing}
            </p>
          ) : null}
          {story.earlier && hidden === 0 ? (
            <p className="text-sm text-muted-foreground">Earlier steps are not shown.</p>
          ) : null}
          {hidden > 0 || nameable ? (
            <div className="flex flex-wrap gap-2">
              {hidden > 0 ? (
                <Button variant="ghost" size="sm" onClick={() => setHidden(0)}>
                  <ClockCounterClockwiseIcon aria-hidden="true" />
                  {`${hidden} earlier`}
                </Button>
              ) : null}
              {nameable ? (
                <Button variant="ghost" size="sm" aria-expanded={named} onClick={() => setNamed(!named)}>
                  <ListBulletsIcon aria-hidden="true" />
                  {named ? 'Hide step names' : 'Step names'}
                </Button>
              ) : null}
            </div>
          ) : null}
          {lines.length > 0 ? (
            <WorkLines lines={lines.slice(hidden)} named={named} />
          ) : over ? null : (
            <EmptyState tier="line" cause="It has not said anything yet." />
          )}
          {present ? <PresentStep present={present} /> : null}
        </div>
      ) : view === 'files' ? (
        <div className="pt-3">{over ? <Touched files={files} /> : <LeadFiles session={session} />}</div>
      ) : (
        <div className="pt-3">
          <Screen session={session} />
        </div>
      )}
    </Section>
  )
}

/** Where it stands now, under its last line. */
export function PresentStep({ present }: { present: Present }) {
  return (
    <section aria-label="Now" aria-live="polite" className="flex items-baseline gap-3 text-sm">
      <Swatch color={LAMP[present.tone === 'live' ? 'good' : 'neutral']} />
      <p className="min-w-0 flex-1 font-semibold wrap-anywhere">{present.words}</p>
      {present.since ? (
        <p className="shrink-0 text-muted-foreground tabular-nums">since {clockTime(present.since)}</p>
      ) : null}
    </section>
  )
}

function Touched({ files }: { files: readonly string[] }) {
  return (
    <ul aria-label="Files it changed" className="gap-6 font-mono text-xs wrap-anywhere @regular:columns-2">
      {files.map((name) => (
        <li key={name}>{name}</li>
      ))}
    </ul>
  )
}

/** Its terminal as it stood: one look when it is shown, another on "Again". */
export function Screen({ session }: { session: string }) {
  const screen = useScreenText(session, true)
  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex items-center gap-3">
        <p className="text-xs text-muted-foreground">
          {screen.data ? `As it stood at ${clockTime(screen.data.at)}` : 'Reading its screen'}
        </p>
        <Button variant="secondary" size="sm" disabled={screen.isFetching} onClick={() => void screen.refetch()}>
          Again
        </Button>
      </div>
      {screen.data ? (
        <Card className="w-full">
          <pre className="p-3 font-mono text-xs wrap-anywhere whitespace-pre-wrap">{screen.data.text}</pre>
        </Card>
      ) : null}
      {screen.error ? <EmptyState tier="line" cause="No terminal answers. Press Again." /> : null}
    </div>
  )
}

export function Helpers({ story }: { story: Story }) {
  const ended = story.entries.filter((entry: StoryEntry) => entry.kind === 'helper')
  const rows = [
    ...story.helpers.map((h) => ({ key: h.id, title: h.title, words: `at work since ${clockTime(h.since)}` })),
    ...ended.map((h) => ({
      key: `${h.n}`,
      title: h.text ?? 'A helper',
      words: `${clockTime(h.from)}, ${lengthWords(Date.parse(h.to) - Date.parse(h.from))}`,
    })),
  ]
  if (rows.length === 0) return null
  return (
    <Section divided title="Helpers" headingLevel={3}>
      <ul className="flex flex-col gap-2">
        {rows.map((row) => (
          <li key={row.key} className="flex flex-col">
            <span className="text-sm wrap-anywhere">{row.title}</span>
            <span className="text-xs text-muted-foreground tabular-nums">{row.words}</span>
          </li>
        ))}
      </ul>
    </Section>
  )
}

export function Before({ renewals }: { renewals: ThreadView['renewals'] }) {
  if (renewals.length === 0) return null
  return (
    <Section divided title="Agents before it">
      <ul className="flex flex-col gap-2">
        {renewals.map((one) => (
          <li key={one.at} className="flex flex-col">
            <span className="text-sm wrap-anywhere">{one.reason}</span>
            <span className="text-xs text-muted-foreground tabular-nums">ended {clockTime(one.at)}</span>
          </li>
        ))}
      </ul>
    </Section>
  )
}
