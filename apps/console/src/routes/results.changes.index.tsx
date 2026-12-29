import { createFileRoute } from '@tanstack/react-router'
import { CHANGE_DAYS_MAX, type ChangeView } from '@software-factory/contract'
import { useControl } from 'basalt-ui'
import { filters, filter } from 'basalt-ui/controls'
import { ChangeList } from '@/components/overview/change-list'
import { HeadPart, Part } from '@/components/overview/part'
import { Page, PageHead } from '@/components/page'
import { changesAnswer } from '@/lib/answers'
import { viewTabs } from '@/components/views'
import { VERDICT_WORDS } from '@/lib/changes'
import { changesFilters } from '@/lib/filters'
import { useChangesOffered, useChangesReading } from '@/queries/now'

export const Route = createFileRoute('/results/changes/')({
  validateSearch: changesFilters.validateSearch,
  search: { middlewares: changesFilters.middlewares },
  component: Changes,
})

/** Every change to the machine, newest first, filtered by limit and by verdict with its count. */
function Changes() {
  const reading = useChangesReading(CHANGE_DAYS_MAX)
  const { limits, verdicts } = useChangesOffered(CHANGE_DAYS_MAX)
  return (
    <Page>
      <PageHead
        title="Changes"
        tools={{
          tabs: viewTabs('/results/changes'),
          controls: filters([
            filter(changesFilters.field.verdict, 'Verdict', {
              options: [
                { value: '' as const, label: 'All' },
                ...verdicts.map(({ verdict }) => ({ value: verdict, label: VERDICT_WORDS[verdict] })),
              ],
              facets: verdicts.map(({ verdict, count }) => ({ value: verdict, count })),
            }),
            filter(changesFilters.field.limit, 'Limit', {
              options: [{ value: '', label: 'All' }, ...limits.map((name) => ({ value: name, label: name }))],
            }),
          ]),
        }}
      >
        <HeadPart name="changes-head" reading={reading}>
          {(changes) => ({ sentence: changesAnswer(changes.length) })}
        </HeadPart>
      </PageHead>
      <Part name="changes" reading={reading} height={480}>
        {(changes) => <Listed changes={changes} />}
      </Part>
    </Page>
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
