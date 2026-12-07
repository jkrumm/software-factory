import { INTAKE_KINDS, NEED_KINDS, type NeedItem } from '@software-factory/contract'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { useControl } from 'basalt-ui'
import { filterSlot, spec } from 'basalt-ui/controls'
import { Section, SplitPage, useSizeClass } from 'basalt-ui/page'
import { Alert } from 'basalt-ui/ui/alert'
import { Sheet, SheetContent } from 'basalt-ui/ui/sheet'
import { pick } from '@/lib/pick-control'
import { useState } from 'react'
import { InfoHint, type InfoWord } from '@/components/kit'
import { GroupHeading } from '@/components/needs/headings'
import { Desk, PushToMacbook } from '@/components/needs/desk'
import { NeedCard, NeedDetail } from '@/components/needs/card'
import { OwnerLoadLine } from '@/components/needs/owner-load'
import { DefaultedList } from '@/components/needs/defaulted'
import { SetByYouList } from '@/components/needs/set-by-you'
import { SinceBand } from '@/components/needs/since-band'
import { NeedsSkeleton } from '@/components/skeletons'
import { EmptyState, Page, PageHeader } from '@/components/page'
import {
  intakeOf,
  KIND_LABEL,
  kindCounts,
  needsNote,
  projectCounts,
  projectsOfNeeds,
  visibleNeeds,
  visibleSettings,
} from '@/lib/needs'
import { needsFilters } from '@/lib/filters'
import { useNow } from '@/lib/now'
import { useOpenIssueCards, useNeeds } from '@/queries/needs'
import { useScreen, useScreenNote } from '@/lib/screen'

interface NeedsSearch {
  item?: string
  kind?: NeedItem['kind']
  project?: string
}

/** The words an InfoHint defines for a kind's heading. */
const KIND_HINT = {
  review: 'review',
  decision: 'decision',
  errand: 'errand',
  held_signal: 'quarantined signal',
  long_wait: 'long wait',
  gate: 'gate',
} as const satisfies Record<NeedItem['kind'], InfoWord>

export const Route = createFileRoute('/needs-you')({
  /**
   * `item` is the deep link of one item: `/needs-you?item=<key>`, also where `/checkpoints/<key>` lands. `kind` shows one
   * kind and `project` one project (the repo, or "App feedback"); both are linkable. `mode=desk` is Back at desk.
   */
  validateSearch: needsFilters.validateSearch,
  search: { middlewares: needsFilters.middlewares },
  component: NeedsYou,
})

function NeedsYou() {
  const needs = useNeeds()
  const { data, error, dataUpdatedAt } = needs
  const screen = useScreen(needs)
  const note = useScreenNote(screen, error)
  const [mode] = useControl(needsFilters.field.mode)
  const [rawItem] = useControl(needsFilters.field.item)
  const openId = rawItem || undefined
  const desk = mode === 'desk'
  const sheet = useSizeClass() === 'compact'
  const [rawKind] = useControl(needsFilters.field.kind)
  const only = rawKind === '' ? undefined : rawKind
  const [rawProject] = useControl(needsFilters.field.project)
  const project = rawProject === '' ? undefined : rawProject
  const navigate = useNavigate({ from: Route.fullPath })
  const now = useNow(30_000)
  const cards = useOpenIssueCards()
  const [sent, setSent] = useState<string | null>(null)
  // a snapshot restored from storage may be older than the item: say it is settled only on data fetched since the page opened
  const [openedAt] = useState(() => Date.now())

  const filters: NeedsSearch = { ...(only ? { kind: only } : {}), ...(project ? { project } : {}) }
  const closeItem = () => needsFilters.field.item.clear({ replace: true })
  const onSent = (message: string) => {
    setSent(message)
    closeItem()
  }
  if (!data)
    return (
      <Page fluid>
        <PageHeader title="Needs you" loading={screen === 'loading'} holdBar={screen === 'loading'} note={note} />
        <div className="flex min-w-0 flex-col gap-8">
          <SinceBand now={now} />
          {screen === 'loading' ? <NeedsSkeleton /> : null}
        </div>
      </Page>
    )

  const { yours } = data.counts
  const total = data.items.length
  const unknown = openId !== undefined && dataUpdatedAt >= openedAt && !data.items.some((i) => i.id === openId)
  const notice = unknown ? (
    <Alert tone="neutral">
      That one is already answered.{' '}
      <Link to="/needs-you" {...needsFilters.field.item.link('')} className="underline underline-offset-4">
        Back to the list
      </Link>
    </Alert>
  ) : sent ? (
    <Alert tone="neutral">{sent}</Alert>
  ) : null

  if (total === 0 && data.setByYou.length === 0 && (data.defaulted ?? []).length === 0) {
    return (
      <Page fluid>
        <PageHeader title="Needs you" />
        <div className="flex min-w-0 flex-col gap-8">
          <SinceBand now={now} />
          <div className="flex min-w-0 flex-col gap-4">
            <OwnerLoadLine load={data.load} />
            {notice}
            <EmptyState title="Nothing waits on you" cause="The factory will say here when it needs a decision." />
          </div>
        </div>
      </Page>
    )
  }

  const errandCount = data.counts.errand
  const modes = (
    <nav aria-label="View" className="flex items-center gap-4 text-sm">
      <Link
        to="/needs-you"
        {...needsFilters.field.mode.link('')}
        replace={false}
        aria-current={desk ? undefined : 'page'}
        className={
          desk ? 'text-muted-foreground underline-offset-4 hover:underline' : 'font-medium underline underline-offset-4'
        }
      >
        Yours ({yours})
      </Link>
      <Link
        to="/needs-you"
        {...needsFilters.field.mode.link('desk')}
        replace={false}
        aria-current={desk ? 'page' : undefined}
        className={
          desk ? 'font-medium underline underline-offset-4' : 'text-muted-foreground underline-offset-4 hover:underline'
        }
      >
        Back at desk ({errandCount})
      </Link>
    </nav>
  )
  if (desk) {
    return (
      <Page fluid>
        <PageHeader title="Back at desk" note="What needs your hands, by where they must be." />
        <div className="flex min-w-0 flex-col gap-4">
          {modes}
          {notice}
          <PushToMacbook items={data.items} onSent={onSent} />
          {errandCount === 0 ? (
            <EmptyState
              title="Nothing needs your hands"
              cause="An errand shows here when it needs a device or a portal."
            />
          ) : (
            <Desk items={data.items} onSent={onSent} />
          )}
        </div>
      </Page>
    )
  }

  const titles = new Map((cards.data?.issues ?? []).map((card) => [card.ref, card.title]))
  const visible = visibleNeeds(data.items, filters, openId)
  const selected = visible.find((item) => item.id === openId)
  const issueTitleOf = (item: NeedItem) => (item.issue ? (titles.get(item.issue) ?? null) : null)
  const detail = selected ? (
    <NeedDetail key={selected.id} item={selected} issueTitle={issueTitleOf(selected)} onSent={onSent} />
  ) : null
  const settings = visibleSettings(data.setByYou, filters)
  const defaulted = filters.kind
    ? []
    : (data.defaulted ?? []).filter((line) => !filters.project || line.repo === filters.project)
  const firstIntake = INTAKE_KINDS.find((kind) => visible.some((i) => i.kind === kind))
  const kinds = kindCounts(data.items, project)
  const projects = projectCounts(data.items, only)
  const projectNames = projectsOfNeeds(data.items, project)
  const controls = filterSlot([
    spec(needsFilters.field.kind, 'Kind', {
      options: [{ value: '', label: 'All' }, ...NEED_KINDS.map((kind) => ({ value: kind, label: KIND_LABEL[kind] }))],
      facets: NEED_KINDS.map((kind) => ({ value: kind, count: kinds[kind] })),
    }),
    spec(needsFilters.field.project, 'Project', {
      as: pick,
      options: [{ value: '', label: 'All' }, ...projectNames.map((name) => ({ value: name, label: name }))],
      facets: projectNames.map((name) => ({ value: name, count: projects[name] ?? 0 })),
    }),
  ])
  return (
    <Page fluid>
      <PageHeader
        title="Needs you"
        note={needsNote(visible.length, data.counts, only !== undefined || project !== undefined)}
        controls={controls}
      />
      <div className="flex min-w-0 flex-col gap-8">
        <SinceBand now={now} />
        <div className="flex min-w-0 flex-col gap-4">
          <OwnerLoadLine load={data.load} />
          {modes}
          {notice}
          <PushToMacbook items={data.items} onSent={onSent} />
          {only || project ? (
            <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
              <span>
                Showing {visible.length} of {total}
              </span>
              <span aria-hidden>&middot;</span>
              <span>
                {[only ? `Kind: ${KIND_LABEL[only]}` : null, project ? `Project: ${project}` : null]
                  .filter(Boolean)
                  .join(', ')}
              </span>
              <span aria-hidden>&middot;</span>
              <Link
                to="/needs-you"
                {...needsFilters.field.kind.link('')}
                replace={false}
                className="underline underline-offset-4 hover:text-foreground"
              >
                Clear filters
              </Link>
            </p>
          ) : null}
          {yours === 0 && !only && !project ? (
            <p className="text-sm text-muted-foreground">Nothing waits on you.</p>
          ) : null}
          {visible.length === 0 && settings.length === 0 && defaulted.length === 0 && (only || project) ? (
            <EmptyState
              title={project ? 'Nothing matches these filters.' : 'Nothing of this kind waits.'}
              cause="Clear the filter to see the rest."
              action={{
                label: 'Show everything that waits',
                onClick: () => void navigate({ ...needsFilters.field.kind.link(''), replace: false }),
              }}
            />
          ) : null}
          <SplitPage
            selected={selected !== undefined && !sheet}
            onBack={closeItem}
            backLabel="Back to Needs you"
            // with nothing selected the detail is nothing, so the list takes the whole page
            detail={() => (!sheet && selected ? <Section title={selected.title}>{detail}</Section> : null)}
            list={() => (
              <div className="grid min-w-0 gap-4" data-testid="needs-list">
                {NEED_KINDS.map((kind) => {
                  const items = visible.filter((i) => i.kind === kind)
                  if (items.length === 0) return null
                  return (
                    <section key={kind} aria-labelledby={`needs-${kind}`} className="grid min-w-0 gap-2">
                      {kind === firstIntake ? (
                        <div className="flex items-center gap-1 border-t pt-6">
                          <p className="text-base font-semibold tracking-tight">
                            Intake <span className="tabular-nums">{intakeOf(visible).length}</span>
                          </p>
                          <InfoHint word="intake" />
                        </div>
                      ) : null}
                      <GroupHeading
                        id={`needs-${kind}`}
                        label={KIND_LABEL[kind]}
                        count={items.length}
                        hint={KIND_HINT[kind]}
                      />
                      {items.map((i) => (
                        <NeedCard
                          key={i.id}
                          item={i}
                          issueTitle={issueTitleOf(i)}
                          open={openId === i.id}
                          search={{ ...filters, ...needsFilters.field.item.link(openId === i.id ? '' : i.id).search }}
                          onVisit={() => setSent(null)}
                          focusSelection={!sheet}
                        />
                      ))}
                    </section>
                  )
                })}
                <DefaultedList lines={defaulted} />
                <SetByYouList settings={settings} now={now} />
              </div>
            )}
          />
        </div>
      </div>
      {sheet ? (
        <Sheet
          present="bottom"
          open={selected !== undefined}
          onOpenChange={(open) => {
            if (!open) closeItem()
          }}
        >
          {selected ? <SheetContent title={selected.title}>{detail}</SheetContent> : null}
        </Sheet>
      ) : null}
    </Page>
  )
}
