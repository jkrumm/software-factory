import { NOW_WORDS, type ReadIssueDetail } from '@software-factory/contract'
import { useNow } from 'basalt-ui'
import { changeMarkVariants, type ChangeState } from 'basalt-ui/ui/change-mark'
import { actIcon } from '@/components/acts/as-actions'
import { useActs } from '@/components/acts/context'
import { ThingMore } from '@/components/acts/thing-more'
import { useThingActs } from '@/components/acts/use-thing-acts'
import { Lozenge } from '@/components/kit/lozenge'
import { TONE_TEXT } from '@/components/kit/tone'
import { Answer, EmptyState, headActs, PageHead } from '@/components/page'
import { useChangeEntry } from '@/components/peek/use-change-entry'
import { PageBox } from '@/components/talk/page-box'
import { ApiError } from '@/lib/api'
import type { ChangeEntry } from '@/lib/change-entry'
import { regressionCount, type TabKey, waitedWords, waitingOnYou } from '@/lib/issue-page'
import { productPath, WORK } from '@/lib/path'
import { productOfRepo, slugOfProduct } from '@/lib/product'
import { useScreen } from '@/lib/screen'
import { useIssue } from '@/queries/detail'
import { useProductsLive } from '@/queries/products'
import { ChangeMain } from './main'
import { ChangeSide } from './side'
import { IssueSkeleton } from './skeleton'

/** What the Issue shows while it loads or when it cannot be shown. `narrow`: the column is a panel's, not the page's. */
export function IssueGap({ id, narrow }: { id: string; narrow?: boolean }) {
  const issue = useIssue(id)
  const { error } = issue
  const screen = useScreen(issue)
  if (error instanceof ApiError && error.status === 404)
    return (
      <EmptyState
        title="No such Issue"
        cause="It may have a different number than the link says. Search for it in the command palette."
      />
    )
  if (screen === 'failed')
    return (
      <EmptyState title="This Issue is not available" cause="The factory could not be reached. It will try again." />
    )
  return <IssueSkeleton narrow={narrow} />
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
  const wanted = ['live-page', 'write', 'ask']
  const shown = wanted.flatMap((id) => acts?.find((act) => act.id === id && act.grey === undefined) ?? [])
  const his = waitingOnYou(issue)
  const regressions = regressionCount(issue)
  const strong = entry.line?.strong ?? entry.word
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
          primary: at === 0,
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
        regressions > 0 ? <Lozenge key="regressed" tone="bad">{`Regressed ${regressions}×`}</Lozenge> : null,
        issue.gate ? (
          <Lozenge key="gate" tone="accent">
            Owner gate
          </Lozenge>
        ) : null,
      ]}
    />
  )
}

/**
 * The change's page: its name, what there is now or what it waits for, then how it was made, folded. `?tab=` of an older
 * link opens the fold that holds what that tab held.
 */
export function IssueView({ id, tab }: { id: string; tab: TabKey | undefined }) {
  const now = useNow(30_000)
  const { issue, entry, unread } = useChangeEntry(id)
  // the product the change is one of stands above its name; Work where no product has its repo
  const live = useProductsLive().data
  const product = issue && live ? productOfRepo(live, issue.repoName) : null
  const above = product === null ? WORK : productPath(slugOfProduct(product), product)
  if (!issue || !entry)
    return (
      <>
        <PageHead title={`Issue ${id}`} parent={WORK} />
        <IssueGap id={id} />
      </>
    )
  return (
    <>
      <PageHead title={issue.title} parent={above}>
        <Head issue={issue} entry={entry} now={now} />
      </PageHead>
      <div className="@container flex flex-col gap-8">
        {unread ? <p className={`text-sm ${TONE_TEXT.warn}`}>Its station could not be read</p> : null}
        <div className="grid items-start gap-8 @wide:grid-cols-3">
          <div className="min-w-0 @wide:col-span-2">
            <ChangeMain issue={issue} entry={entry} now={now} tab={tab} />
          </div>
          <ChangeSide issue={issue} entry={entry} now={now} />
        </div>
        {/* an agent at work on it has its own box, on its page */}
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
