import { PageBox } from '@/components/talk/page-box'
import { Activity } from '@/components/issue/activity'
import { ChainAround, Properties } from '@/components/issue/aside'
import { Checkpoints } from '@/components/issue/checkpoints'
import { Evidence } from '@/components/issue/evidence'
import { IssueAnswer, IssueLead } from '@/components/issue/header'
import { Overview } from '@/components/issue/overview'
import { LongStay } from '@/components/issue/long-stay'
import { ItsWay } from '@/components/issue/way'
import { issueNumber } from '@/lib/needs'
import { IssueSkeleton } from '@/components/issue/skeleton'
import { TONE_TEXT, TONE_TINT } from '@/components/kit/tone'
import { EmptyState, PageHead } from '@/components/page'
import { Tabs, TabsList, TabsContent as TabsPanel, TabsTrigger as TabsTab } from 'basalt-ui/ui/tabs'
import { ApiError } from '@/lib/api'
import { useScreen } from '@/lib/screen'
import { productPath, WORK } from '@/lib/path'
import { productOfRepo, slugOfProduct } from '@/lib/product'
import { useProductsLive } from '@/queries/products'
import { checkpointTally, defaultTab, TAB_LABEL, type TabKey, tabCounts, tabOf, tabOrder } from '@/lib/issue-page'
import { useNow } from 'basalt-ui'
import { useIssue } from '@/queries/detail'
import { cn } from 'basalt-ui/core/cn'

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

/**
 * The Issue: its head, tabs and the properties beside them (under them in a `peek`, where the column is narrow). The page
 * and the peek panel show this one view; the tab is the caller's (a search param either way).
 */
export function IssueView({
  id,
  tab,
  onTab,
  peek,
}: {
  id: string
  tab: TabKey | undefined
  onTab: (tab: TabKey) => void
  peek?: boolean
}) {
  const now = useNow(30_000)
  const { data } = useIssue(id)
  // the product the change is one of stands above its name; Work where no product has its repo
  const live = useProductsLive().data
  const product = data && live ? productOfRepo(live, data.repoName) : null
  const above = product === null ? WORK : productPath(slugOfProduct(product), product)
  if (!data)
    return peek ? (
      <IssueGap id={id} narrow />
    ) : (
      <>
        <PageHead title={`Issue ${id}`} parent={WORK} />
        <IssueGap id={id} />
      </>
    )

  const counts = tabCounts(data)
  const open = checkpointTally(data).open
  const closed = data.state === 'closed'
  // an address can carry any word: the router passes it through beside the validated search
  const current = tabOf(tab) ?? defaultTab(closed)
  const tabs = (
    <TabsList aria-label="Issue sections">
      {tabOrder(closed).map((key) => (
        <TabsTab key={key} value={key}>
          {TAB_LABEL[key]}
          {/* while something is open its dot is the count: two numbers side by side read as one */}
          {counts[key] && !(key === 'checkpoints' && open > 0) ? (
            // a narrow column has no room for them: the last tab would leave the screen
            <span className="hidden text-xs font-normal text-muted-foreground tabular-nums @regular:inline">
              {counts[key]}
            </span>
          ) : null}
          {key === 'checkpoints' && open > 0 ? (
            <span
              className={cn(
                'inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-xs font-medium tabular-nums',
                TONE_TINT.warn,
                TONE_TEXT.warn,
              )}
            >
              <span className="sr-only">Open: </span>
              {open}
            </span>
          ) : null}
        </TabsTab>
      ))}
    </TabsList>
  )
  return (
    <Tabs variant="pill" value={current} onValueChange={(value) => onTab(tabOf(value) ?? defaultTab(closed))}>
      <div className="min-w-0">
        {peek ? (
          <div className="flex min-w-0 flex-col gap-4 pb-6">
            <IssueAnswer issue={data} now={now} />
            {tabs}
          </div>
        ) : (
          <PageHead
            title={data.title}
            parent={above}
            tools={{ tabs: { kind: 'controls-slot', count: 1, render: () => tabs } }}
          >
            <IssueAnswer issue={data} now={now} />
          </PageHead>
        )}
        {/* the page's own column widths follow this container; a peek stays one column */}
        <div className="@container flex flex-col gap-8">
          <IssueLead issue={data} />
          <LongStay issue={data.ref} />
          <div className={cn('grid items-start gap-8', !peek && '@wide:grid-cols-[minmax(0,1fr)_auto]')}>
            <div className="min-w-0">
              <TabsPanel value="way">
                <ItsWay id={Number(issueNumber(data.ref))} />
              </TabsPanel>
              <TabsPanel value="overview">
                <Overview issue={data} now={now} />
              </TabsPanel>
              <TabsPanel value="activity">
                <Activity issue={data} now={now} />
              </TabsPanel>
              <TabsPanel value="evidence">
                <Evidence issue={data} now={now} />
              </TabsPanel>
              <TabsPanel value="checkpoints">
                <Checkpoints issue={data} now={now} />
              </TabsPanel>
            </div>
            <aside aria-label="About this Issue" className={cn('flex min-w-0 flex-col gap-8', !peek && '@wide:w-88')}>
              <Properties issue={data} />
              <ChainAround issue={data} />
            </aside>
          </div>
          {/* an agent at work on it has its own box, on its page */}
          {peek || data.state === 'working' ? null : (
            <PageBox
              hint={closed ? 'Ask about this change, or say what should follow' : 'Change the order, or ask about it'}
              about={data.title}
              of={data.repoName}
            />
          )}
        </div>
      </div>
    </Tabs>
  )
}
