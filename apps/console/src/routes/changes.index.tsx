import { createFileRoute } from '@tanstack/react-router'
import { CHANGE_DAYS_MAX, type ChangeView } from '@software-factory/contract'
import { useControl } from 'basalt-ui'
import { filterSlot, spec } from 'basalt-ui/controls'
import { Button } from 'basalt-ui/ui/button'
import { ChangeList } from '@/components/overview/change-list'
import { Part } from '@/components/overview/part'
import { Page, PageHeader } from '@/components/page'
import { limitsNamed, VERDICT_WORDS, verdictCounts } from '@/lib/changes'
import { changesFilters } from '@/lib/filters'
import { useChangesReading } from '@/queries/now'

export const Route = createFileRoute('/changes/')({
  validateSearch: changesFilters.validateSearch,
  search: { middlewares: changesFilters.middlewares },
  component: Changes,
})

/** Every change to the machine, newest first: a count per verdict on top, filtered by limit and verdict. */
function Changes() {
  const reading = useChangesReading(CHANGE_DAYS_MAX)
  return (
    <Page wide>
      <Part name="changes-head" reading={reading} height={32} stamp={false}>
        {(changes) => <Filters changes={changes} />}
      </Part>
      <Part name="changes" reading={reading} height={480}>
        {(changes) => <Listed changes={changes} />}
      </Part>
    </Page>
  )
}

function Filters({ changes }: { changes: ChangeView[] }) {
  const [verdict, setVerdict] = useControl(changesFilters.field.verdict)
  const limits = limitsNamed(changes)
  return (
    <>
      <PageHeader
        title="Changes"
        controls={filterSlot([
          spec(changesFilters.field.limit, 'Limit', {
            options: [{ value: '', label: 'All' }, ...limits.map((name) => ({ value: name, label: name }))],
          }),
        ])}
      />
      <div data-testid="change-counts" className="flex flex-wrap gap-2 pb-4">
        {verdictCounts(changes).map((entry) => (
          <Button
            key={entry.verdict}
            type="button"
            size="sm"
            variant={verdict === entry.verdict ? 'secondary' : 'ghost'}
            aria-pressed={verdict === entry.verdict}
            onClick={() => setVerdict(verdict === entry.verdict ? '' : entry.verdict)}
          >
            {VERDICT_WORDS[entry.verdict]} {entry.count}
          </Button>
        ))}
      </div>
    </>
  )
}

function Listed({ changes }: { changes: ChangeView[] }) {
  const [verdict] = useControl(changesFilters.field.verdict)
  const [limit] = useControl(changesFilters.field.limit)
  const shown = changes.filter(
    (change) => (verdict === '' || change.verdict === verdict) && (limit === '' || change.limit === limit),
  )
  if (shown.length === 0)
    return (
      <p className="text-muted-foreground">
        {changes.length === 0 ? 'Nothing was changed on the machine yet.' : 'No change matches the filters.'}
      </p>
    )
  return <ChangeList changes={shown} label="Changes" />
}
