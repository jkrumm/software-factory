import { EmptyState } from 'basalt-ui/page'
import { CHANGE_DAYS_MAX, CHANGE_WORDS, type ChangeView } from '@software-factory/contract'
import { useControl } from 'basalt-ui'
import { ControlHome, FilterSet, filter } from 'basalt-ui/controls'
import { Button } from 'basalt-ui/ui/button'
import { Segmented } from 'basalt-ui/ui/segmented'
import { ChangeList } from '@/components/fast/change-list'
import { Part } from '@/components/overview/part'
import { judgedKinds, VERDICT_WORDS } from '@/lib/changes'
import { fastFilters } from '@/lib/filters'
import { open, type Reading } from '@/lib/sealed'
import { useChangesReading } from '@/queries/now'

/** Rows before "Show more". */
const SHOWN = 40

export const useFactoryChanges = (): Reading<ChangeView[]> => useChangesReading(CHANGE_DAYS_MAX)

/** The fold's own line: "The last year: 93 of 277 worked". The list reaches as far back as a change is kept. */
export function changesSummary(reading: Reading<ChangeView[]>): string {
  const changes = open(reading)
  if (!changes) return 'The last year'
  const judged = judgedKinds(changes)
  return `The last year: ${judged.filter((change) => change.verdict === 'worked').length} of ${judged.length} worked`
}

/** What was changed on the machine, newest first, narrowed by verdict and by the limit each serves. */
export function FactoryChanges({ reading }: { reading: Reading<ChangeView[]> }) {
  return (
    <Part name="changes" reading={reading} height={480}>
      {(changes) => <Narrowed changes={changes} />}
    </Part>
  )
}

function Narrowed({ changes }: { changes: ChangeView[] }) {
  const [verdict, setVerdict] = useControl(fastFilters.field.verdict)
  const [limit] = useControl(fastFilters.field.limit)
  const [shown, setShown] = useControl(fastFilters.field.shown)
  const ofLimit = limit === '' ? changes : changes.filter((change) => change.limit === limit)
  const limits = [...new Set(changes.flatMap((change) => change.limit ?? []))].toSorted()
  const judged = judgedKinds(ofLimit)
  const listed = verdict === '' ? ofLimit : judged.filter((change) => change.verdict === verdict)
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <ControlHome home="view-mode">
          <Segmented
            variant="chips"
            size="sm"
            aria-label="Verdict"
            value={verdict}
            onValueChange={(next: typeof verdict) => setVerdict(next)}
            options={[
              { value: '' as const, label: 'All', count: judged.length },
              ...CHANGE_WORDS.map((value) => ({
                value,
                label: VERDICT_WORDS[value],
                count: judged.filter((change) => change.verdict === value).length,
              })),
            ]}
          />
        </ControlHome>
        {limits.length === 0 && limit === '' ? null : (
          <FilterSet
            specs={[
              filter(fastFilters.field.limit, 'Limit', {
                options: [{ value: '', label: 'All' }, ...limits.map((name) => ({ value: name, label: name }))],
              }),
            ]}
          />
        )}
      </div>
      {listed.length === 0 ? (
        <EmptyState
          tier="line"
          cause={changes.length === 0 ? 'Nothing was changed on the machine yet.' : 'No change matches.'}
        />
      ) : (
        <ChangeList changes={listed.slice(0, shown)} label="Factory changes" />
      )}
      {listed.length > shown ? (
        <Button size="sm" variant="ghost" className="self-start" onClick={() => setShown(shown + SHOWN)}>
          {listed.length - shown} more
        </Button>
      ) : null}
    </div>
  )
}
