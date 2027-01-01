import { LEADS_KEPT_MS, OWNER_WORDS, type ReadIssueDetail } from '@software-factory/contract'
import { CaretRightIcon } from '@phosphor-icons/react'
import { Link } from '@tanstack/react-router'
import { useFormat, useNow } from 'basalt-ui'
import { Facts, Section } from 'basalt-ui/page'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from 'basalt-ui/ui/collapsible'
import { TimeBar } from '@/components/agent/steps-bar'
import { agentOver, changedFiles, clockTime, timeline } from '@/lib/agent'
import { dollars } from '@/lib/issue-page'
import { lengthWords } from '@/lib/work-lines'
import { type Story, useStory } from '@/queries/story'
import { LINK_CLASS } from './source-link'

/** A link of the block that a thumb can hit. */
const TAP_LINK = `${LINK_CLASS} inline-flex min-h-6 items-center pointer-coarse:min-h-11`

type Issue = ReadIssueDetail
type Card = Issue['sessions'][number]

const LEAD = /^lead-\d+-(\d+)$/

const attemptsOf = (issue: Issue): Card[] => issue.sessions.filter((one) => LEAD.test(one.id))

/** Whether the change has an agent to show. */
export const hasAgents = (issue: Issue): boolean => attemptsOf(issue).length > 0

const atWork = (issue: Issue, session: string): boolean =>
  issue.state !== 'queued' && issue.state !== 'settling' && issue.state !== 'closed' && !agentOver(issue, session)

const capital = (word: string) => `${word.charAt(0).toUpperCase()}${word.slice(1)}`

const machineOf = (card: Card): string | null => {
  const id = card.terminal?.id
  if (!id) return null
  const host = id.includes('/') ? (id.split('/')[0] ?? '') : 'mini'
  const name = OWNER_WORDS[host] ?? host
  return `on the ${name}`
}

/** Its model, where it ran, how long and what it cost: what is not known is left out. */
function figuresOf(issue: Issue, card: Card, newest: boolean): string {
  const seat = newest ? issue.ranOn : null
  const model = seat ? `${capital(seat.tier)}, ${seat.effort}` : card.model ? capital(card.model) : null
  const { elapsedMs, cost } = card.insights
  return [
    [model, machineOf(card)].filter(Boolean).join(' '),
    elapsedMs >= 60_000 ? lengthWords(elapsedMs) : null,
    cost ? dollars(cost) : null,
  ]
    .filter(Boolean)
    .join(', ')
}

/** Each helper with its title, start and length; its words are not recorded. */
function helpersOf(story: Story): { key: string; words: string }[] {
  return [
    ...story.helpers.map((one) => ({ key: one.id, words: `${one.title}, at work since ${clockTime(one.since)}` })),
    ...story.entries
      .filter((entry) => entry.kind === 'helper')
      .map((one) => ({
        key: `${one.n}`,
        words: `${one.text ?? 'A helper'}, ${clockTime(one.from)}, ${lengthWords(Date.parse(one.to) - Date.parse(one.from))}`,
      })),
  ]
}

function ChangedFiles({ files }: { files: readonly string[] }) {
  return (
    <Collapsible>
      <CollapsibleTrigger className="group flex">
        <span className="flex items-center gap-1.5 pointer-coarse:min-h-11">
          <CaretRightIcon aria-hidden="true" className="size-3 shrink-0 group-data-open:rotate-90" />
          {files.length === 1 ? 'Changed 1 file' : `Changed ${files.length} files`}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul aria-label="Files it changed" className="flex flex-col gap-0.5 pt-1 pl-4 font-mono text-xs wrap-anywhere">
          {files.map((name) => (
            <li key={name}>{name}</li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  )
}

/** One attempt: what it is, the way to watch it or to what it said, its helpers and, once it ended, what it left. */
function Attempt({ issue, card, newest, onPage }: { issue: Issue; card: Card; newest: boolean; onPage: boolean }) {
  const f = useFormat()
  const running = atWork(issue, card.id)
  const story = useStory(card.id, running)
  const now = useNow(30_000)
  const entries = story.data?.entries ?? []
  // the store drops a change's words this long after it closed, and keeps them while it is open
  const keptUntil = issue.closedAt ? Date.parse(issue.closedAt) + LEADS_KEPT_MS : null
  // the prune runs hourly: words past their date are said as gone
  const said = !running && entries.length > 0 && (keptUntil === null || keptUntil > now)
  const helpers = story.data ? helpersOf(story.data) : []
  const files = running ? [] : changedFiles(entries)
  const segments = running ? [] : timeline(entries)
  const figures = figuresOf(issue, card, newest)
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="flex flex-wrap items-center gap-x-3">
        {figures ? <span>{figures}</span> : null}
        {(running && !onPage) || said ? (
          <Link
            to="/issues/$id"
            params={{ id: String(issue.id) }}
            // oxlint-disable-next-line basalt/router-search -- the Issue's route validates ?agent= itself and no field owns it; no basalt-ui gap
            search={{ agent: card.id }}
            data-peek="off"
            className={TAP_LINK}
            resetScroll={false}
            onClick={() => document.getElementById(`agent-${card.id}`)?.scrollIntoView({ block: 'start' })}
          >
            {running ? 'Watch it' : 'What it said'}
          </Link>
        ) : null}
      </p>
      {helpers.length > 0 ? (
        <ul aria-label="Helpers" className="flex flex-col gap-1">
          {helpers.map((one) => (
            <li key={one.key} className="wrap-anywhere">
              <span className="text-muted-foreground">Helper </span>
              {one.words}
            </li>
          ))}
        </ul>
      ) : null}
      {segments.length > 0 ? <TimeBar segments={segments} /> : null}
      {files.length > 0 ? <ChangedFiles files={files} /> : null}
      {running || story.data === undefined ? null : (
        <p className="text-xs text-muted-foreground">
          {said
            ? keptUntil === null
              ? 'Its words are kept until 30 days after the change closes'
              : `Its words are kept until ${f.date(new Date(keptUntil), 'day')}`
            : keptUntil !== null && keptUntil <= now
              ? 'Its words are no longer kept'
              : 'Nothing of what it said was kept'}
        </p>
      )}
      {story.isError && !story.data ? <p className="text-muted-foreground">What it did could not be read.</p> : null}
    </div>
  )
}

/** The agents of a change, newest first: the same block at the top of the page's side and in the panel. */
export function Agents({
  issue,
  onPage = false,
}: {
  issue: Issue
  /** the change's page draws the agent at work itself: no way to watch it */
  onPage?: boolean
}) {
  const cards = attemptsOf(issue).toReversed()
  if (cards.length === 0) return null
  const newest = cards[0]?.id
  return (
    <Section divided title={cards.length === 1 ? 'Agent' : 'Agents'}>
      {/* one column of labels: the list takes two from the regular width on */}
      <div className="max-w-96" data-shot="agents">
        <Facts
          rows={cards.map((card) => ({
            label: card.id === newest && atWork(issue, card.id) ? 'Now' : `Attempt ${LEAD.exec(card.id)?.[1] ?? ''}`,
            value: <Attempt key={card.id} issue={issue} card={card} newest={card.id === newest} onPage={onPage} />,
          }))}
        />
      </div>
    </Section>
  )
}
