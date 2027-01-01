import { Loading } from '@/components/loading'
import { NOW_WORDS, type ReadIssueDetail } from '@software-factory/contract'
import { useNow } from 'basalt-ui'
import type { ComponentProps, ReactNode } from 'react'
import { changeMarkVariants, type ChangeState } from 'basalt-ui/ui/change-mark'
import { actIcon } from '@/components/acts/as-actions'
import { useActs } from '@/components/acts/context'
import { ThingMore } from '@/components/acts/thing-more'
import { useThingActs } from '@/components/acts/use-thing-acts'
import { TONE_TEXT } from '@/components/kit/tone'
import { Answer, headActs, PageHead, Missing } from '@/components/page'
import { useChangeEntry } from '@/components/peek/use-change-entry'
import { PageBox } from '@/components/talk/page-box'
import { ApiError } from '@/lib/api'
import type { ChangeEntry } from '@/lib/change-entry'
import { type TabKey, waitedWords, waitingOnYou } from '@/lib/issue-page'
import { productPath, WORK } from '@/lib/path'
import { keyOfProduct, listedOfRepo } from '@/lib/product'
import { useScreen } from '@/lib/screen'
import { useIssue } from '@/queries/detail'
import { useProductsLive } from '@/queries/products'
import { agentOver } from '@/lib/agent'
import { useLeadControls } from '@/components/agent/act'
import { badges } from './badges'
import { ChangeMain } from './main'
import { RunningHead, RunningMain } from './running'
import { ChangeSide } from './side'

/** What the Issue shows while it loads or when it cannot be shown. */
export function IssueGap({ id }: { id: string }) {
  const issue = useIssue(id)
  const { error } = issue
  const screen = useScreen(issue)
  if (error instanceof ApiError && error.status === 404)
    return (
      <Missing
        says="No such Issue"
        why="It may have a different number than the link says. Search for it in the command palette."
      />
    )
  if (screen === 'failed')
    return <Missing says="This Issue is not available" why="The factory could not be reached. It will try again." />
  return <Loading what="the Issue" rows={10} />
}

/** The one mark of a change, by where it stands. */
function markOf(issue: ReadIssueDetail, entry: ChangeEntry): ChangeState {
  if (issue.state === 'closed') return 'shipped'
  if (entry.line?.warn) return 'stuck'
  // set aside or paused by him: the mark Work's list draws for it
  if (issue.state === 'waiting') return 'blocked'
  if (issue.state === 'queued' || issue.state === 'settling') {
    const held = [
      'Cannot start yet',
      `${NOW_WORDS.pausedByYou.word.charAt(0).toUpperCase()}${NOW_WORDS.pausedByYou.word.slice(1)}`,
    ].includes(entry.line?.strong ?? '')
    return held || issue.waitCause ? 'blocked' : 'ready'
  }
  return 'working'
}

/** Its name, where it stands in one line and what is to be done with it. */
function Head({ issue, entry, now }: { issue: ReadIssueDetail; entry: ChangeEntry; now: number }) {
  const thing = { kind: 'change', number: issue.id } as const
  const { acts } = useThingActs(thing)
  const { run } = useActs()
  const wanted = ['live-page', 'ask']
  const shown = wanted.flatMap((id) => acts?.find((act) => act.id === id && act.grey === undefined) ?? [])
  const his = waitingOnYou(issue)
  const strong = entry.line?.strong ?? entry.word
  // what waits on him below has the blue button then
  const asks = his !== null || issue.atOwner.questions.length > 0
  return (
    <Answer
      sentence={issue.title}
      more={<ThingMore thing={thing} label="Change actions" />}
      actions={headActs(
        // the first is the one that leads: the real page where there is one, else asking about it
        shown.map((act, at) => ({
          id: act.id,
          label: act.label,
          icon: actIcon(act.id),
          primary: at === 0 && !asks,
          run: () => run(act, thing),
        })),
      )}
      facts={[
        <span key="state" className="inline-flex items-center gap-2">
          <span aria-hidden className={changeMarkVariants({ state: markOf(issue, entry) })} />
          <span className={entry.line?.warn ? `font-semibold ${TONE_TEXT.warn}` : 'font-semibold'}>{strong}</span>
        </span>,
        entry.line?.quiet ?? null,
        his?.since ? `on you for ${waitedWords(now - Date.parse(his.since))}` : null,
        ...badges(issue),
      ]}
    />
  )
}

/** The attempt at work on a change: the newest, while it is not over. */
function atWorkOn(issue: ReadIssueDetail): string | null {
  if (issue.state === 'queued' || issue.state === 'settling' || issue.state === 'closed') return null
  const session = issue.sessions.at(-1)
  return session && !agentOver(issue, session.id) ? session.id : null
}

/**
 * The change's page: its name, what there is now or what it waits for, then how it was made. A change with an agent on it
 * shows that agent. `?tab=` of an older link opens the fold that holds what that tab held; `?agent=` names an attempt.
 */
export function IssueView({ id, tab, agent }: { id: string; tab: TabKey | undefined; agent: string | undefined }) {
  const now = useNow(30_000)
  const { issue, entry, unread } = useChangeEntry(id)
  // the product the change is one of stands above its name; Work where no product has its repo
  const live = useProductsLive().data
  const product = issue && live ? listedOfRepo(live, issue.repoName) : null
  const above = product === null ? WORK : productPath(keyOfProduct(product), product.product)
  if (!issue || !entry)
    return (
      <>
        <PageHead title={`Issue ${id}`} parent={WORK} />
        <IssueGap id={id} />
      </>
    )
  const session = atWorkOn(issue)
  const unreadLine = unread ? <p className={`text-sm ${TONE_TEXT.warn}`}>Its station could not be read</p> : null
  if (session !== null)
    return (
      <Running
        id={id}
        issue={issue}
        entry={entry}
        now={now}
        tab={tab}
        agent={agent}
        session={session}
        above={above}
        unread={unreadLine}
      />
    )
  return (
    <>
      <PageHead title={issue.title} parent={above}>
        <Head issue={issue} entry={entry} now={now} />
      </PageHead>
      <div className="@container flex flex-col gap-8">
        {unreadLine}
        <div className="flex flex-col gap-8 @wide:flex-row @wide:items-start">
          <div className="min-w-0 @wide:flex-1">
            <ChangeMain issue={issue} entry={entry} now={now} tab={tab} agent={agent} />
          </div>
          <ChangeSide issue={issue} entry={entry} now={now} />
        </div>
        {issue.state === 'working' ? null : (
          <PageBox
            hint={
              issue.state === 'closed'
                ? 'Ask about this change, or say what should follow'
                : 'Change the order, or ask about it'
            }
            about={issue.title}
            of={issue.repoName}
          />
        )}
      </div>
    </>
  )
}

/** The head's Stop and Go on and the box share one state: what he typed goes with Go on. */
function Running({
  id,
  above,
  unread,
  ...props
}: Omit<ComponentProps<typeof RunningMain>, 'controls'> & {
  id: string
  above: ComponentProps<typeof PageHead>['parent']
  unread: ReactNode
}) {
  const controls = useLeadControls(id, props.session)
  return (
    <>
      <PageHead title={props.issue.title} parent={above}>
        <RunningHead issue={props.issue} entry={props.entry} now={props.now} controls={controls} />
      </PageHead>
      <div className="@container flex flex-col gap-8">
        {unread}
        <RunningMain {...props} controls={controls} />
      </div>
    </>
  )
}
