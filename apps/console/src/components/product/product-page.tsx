import { Link } from '@tanstack/react-router'
import type { ProductsLiveModel } from '@software-factory/contract'
import { ChatCircleIcon, CopyIcon } from '@phosphor-icons/react'
import { notify, useNow } from 'basalt-ui'
import { useSizeClass, usePhone } from 'basalt-ui/page'
import { ThingMore } from '@/components/acts/thing-more'
import { FaultCards } from '@/components/overview/faults'
import { PageBox } from '@/components/talk/page-box'
import { CameOut, ItsWay, Moves, ProductChats, ProductClock, ProductDocuments, UsersHave, unread } from './sections'
import { Answer, headActs, Page, PageHead } from '@/components/page'
import { useSayInChat } from '@/components/talk/say-in-chat'
import { chatTargetOf, headSentence, stoppedOf, switchActs } from '@/lib/product'
import { projectSwitchWords } from '@/lib/project'
import { useProductBroken, useProductFaults, useProductNow } from '@/queries/now'
import { useProductShipped, useWayWeek } from '@/queries/products'
import { useProjectIndex } from '@/queries/projects'
import { useThreads } from '@/queries/threads'

const LINK = 'rounded-sm py-0.5 underline-offset-4 focus-ring hover:underline'

/** The one sentence that says how it stands, and the switch of its work. */
function Head({
  product,
  repos,
  reads,
}: {
  product: string
  repos: readonly string[]
  reads: ReturnType<typeof useProductNow>
}) {
  const now = reads.now.data
  const atWork = reads.atWork.data?.agents.filter((agent) => agent.product === product).length ?? null
  // a read that is still out says nothing yet; only one that failed is "not read"
  const pending = [reads.now, reads.atWork].some((read) => read.data === undefined && !read.isError)
  const clock = useNow(30_000)
  const index = useProjectIndex()
  const threads = useThreads()
  const way = useWayWeek()
  const broken = useProductBroken(repos)
  const row = now?.products.find((one) => one.product === product)
  const quiet = atWork === 0 && row?.queued === 0
  const week = useProductShipped(product, 31, quiet)
  const queues = new Map(index.data?.projects.map((one) => [one.name, one.queue] as const))
  const stopped = stoppedOf(repos, queues)
  const limit = now?.limit
  const sentence = pending
    ? null
    : headSentence(
        {
          broken,
          stopped,
          atWork,
          queued: row?.queued ?? null,
          limit: typeof limit?.project === 'string' && repos.includes(limit.project) ? limit.words : null,
          own: row?.own?.words ?? null,
          mergeMinutes: way.data?.products.find((one) => one.product === product)?.parts?.merge ?? null,
          lastShip: week.data?.newestAt,
        },
        clock,
      )
  const switched = index.data?.projects.find((one) => stopped.repos.includes(one.name))
  const words = switched ? projectSwitchWords(switched.queue) : null
  const target = threads.data ? chatTargetOf(threads.data.on, product) : null
  const say = useSayInChat()
  const copy = async (command: string) => {
    await navigator.clipboard.writeText(command)
    notify('success', { message: 'Command copied' })
  }
  const acts =
    index.data && target
      ? switchActs(product, stopped).map((act) =>
          target.on
            ? {
                id: act.label,
                label: act.label,
                icon: ChatCircleIcon,
                loading: () => say.busy,
                run: () => say.run({ to: { product: target.slug }, text: act.text }),
              }
            : { id: act.label, label: `Copy the command: ${act.label}`, icon: CopyIcon, run: () => copy(act.command) },
        )
      : []
  return (
    <Answer
      testId="product-sentence"
      loading={sentence === null}
      sentence={sentence}
      facts={[words]}
      {...(target
        ? { aside: <ThingMore thing={{ kind: 'product', slug: target.slug }} label="Product actions" /> }
        : {})}
      actions={headActs(acts)}
    />
  )
}

/** Each repo's checks and setup, which stay at their old addresses. */
function Repos({ repos }: { repos: readonly string[] }) {
  return (
    <nav aria-label="Repos of this product" className="flex flex-col gap-1 border-t pt-3 text-sm">
      {repos.map((repo) => (
        <div key={repo} className="flex flex-wrap items-baseline gap-x-4">
          <span className="min-w-0 text-muted-foreground wrap-anywhere">{repo}</span>
          <Link to="/projects/$name/health" params={{ name: repo }} className={LINK}>
            Checks
          </Link>
          <Link to="/projects/$name/setup" params={{ name: repo }} className={LINK}>
            Setup
          </Link>
        </div>
      ))}
    </nav>
  )
}

export function ProductPage({ product, live }: { product: string; live: ProductsLiveModel['products'][number] }) {
  const repos = live.repos.map((one) => one.repo)
  const phone = usePhone()
  const beside = useSizeClass() === 'expanded'
  const reads = useProductNow()
  const { now, atWork } = reads
  const faults = useProductFaults(repos)
  const users = <UsersHave repos={live.repos} />
  const moves = <Moves product={product} atWork={atWork} />
  const clock = now.data ? <ProductClock model={now.data} product={product} /> : unread('The last 24 hours', now)
  const shipped = <CameOut product={product} />
  const way = <ItsWay product={product} />
  const chats = <ProductChats product={product} large={phone} />
  const documents = <ProductDocuments product={product} />
  return (
    <Page>
      <PageHead title={product}>
        <Head product={product} repos={repos} reads={reads} />
      </PageHead>
      <FaultCards reading={faults} className="pb-6" />
      {beside ? (
        <div className="grid min-w-0 grid-cols-3 items-start gap-10">
          <div className="col-span-2 flex min-w-0 flex-col gap-8 has-[+:empty]:col-span-3">
            {users}
            {clock}
            {shipped}
            {moves}
            {way}
          </div>
          <div className="flex min-w-0 flex-col gap-8">
            {chats}
            {documents}
          </div>
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-8">
          {users}
          {moves}
          {chats}
          {documents}
          {clock}
          {shipped}
          {way}
        </div>
      )}
      <div className="pt-8">
        <Repos repos={repos} />
      </div>
      <PageBox hint="Say what should happen next" about={product} of={product} />
    </Page>
  )
}
