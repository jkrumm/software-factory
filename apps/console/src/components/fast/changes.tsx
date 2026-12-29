import { CHANGE_WORDS, type ChangeView } from '@software-factory/contract'
import { XIcon } from '@phosphor-icons/react'
import { useControl } from 'basalt-ui'
import { ControlHome } from 'basalt-ui/controls'
import { Button } from 'basalt-ui/ui/button'
import { Segmented } from 'basalt-ui/ui/segmented'
import { ChangeList } from '@/components/fast/change-list'
import { Part } from '@/components/overview/part'
import { VERDICT_WORDS } from '@/lib/changes'
import { fastFilters } from '@/lib/filters'
import { open, type Reading } from '@/lib/sealed'
import { useChangesReading } from '@/queries/now'

/** How far back the factory's own changes are listed. */
const CHANGE_DAYS = 30
/** Rows before "Show more". */
const SHOWN = 40

export const useFactoryChanges = (): Reading<ChangeView[]> => useChangesReading(CHANGE_DAYS)

/** The fold's own line: "30 days: 93 of 277 worked". */
export function changesSummary(reading: Reading<ChangeView[]>): string {
  const changes = open(reading)
  if (!changes) return `${CHANGE_DAYS} days`
  return `${CHANGE_DAYS} days: ${changes.filter((change) => change.verdict === 'worked').length} of ${changes.length} worked`
}

/** What was changed on the machine, newest first, narrowed by verdict (and by the limit a link names). */
export function FactoryChanges({ reading }: { reading: Reading<ChangeView[]> }) {
  return (
    <Part name="changes" reading={reading} height={480}>
      {(changes) => <Narrowed changes={changes} />}
    </Part>
  )
}

function Narrowed({ changes }: { changes: ChangeView[] }) {
  const [verdict, setVerdict] = useControl(fastFilters.field.verdict)
  const [limit, setLimit] = useControl(fastFilters.field.limit)
  const [shown, setShown] = useControl(fastFilters.field.shown)
  const ofLimit = limit === '' ? changes : changes.filter((change) => change.limit === limit)
  const listed = verdict === '' ? ofLimit : ofLimit.filter((change) => change.verdict === verdict)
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
              { value: '' as const, label: 'All', count: ofLimit.length },
              ...CHANGE_WORDS.map((value) => ({
                value,
                label: VERDICT_WORDS[value],
                count: ofLimit.filter((change) => change.verdict === value).length,
              })),
            ]}
          />
        </ControlHome>
        {limit === '' ? null : (
          <Button size="sm" variant="secondary" onClick={() => setLimit('')}>
            Limit: {limit}
            <XIcon aria-hidden />
          </Button>
        )}
      </div>
      {listed.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {changes.length === 0 ? 'Nothing was changed on the machine yet.' : 'No change matches.'}
        </p>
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
