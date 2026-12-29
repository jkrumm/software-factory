import { linkOptions } from '@tanstack/react-router'
import { StatCell, StatGroup } from 'basalt-ui/cards'
import { navTarget } from 'basalt-ui/router'
import { type WorkRow, type WorkTab, stateCounts, STATE_WORDS } from '@/lib/work'

const OPEN = ['running', 'proving', 'waiting', 'ready', 'held'] as const

/**
 * The count of each open state above the tabs, factory-wide and each a way into the list: At work, Proving, Waiting and Ready
 * filter the Moving tab, Held is its own tab. Nothing is said of work not loaded.
 */
export function WorkSummary({
  rows,
  tab,
  picked,
  failed,
}: {
  rows: readonly WorkRow[] | undefined
  tab: WorkTab
  picked: readonly string[]
  failed: boolean
}) {
  const counts = rows ? stateCounts(rows) : null
  const phase = rows ? 'ready' : failed ? ({ tag: 'error', message: 'Not loaded' } as const) : 'loading'
  return (
    <section aria-label="Where the work stands" data-testid="work-summary" data-shot="work-summary">
      <StatGroup variant="strip" label="Open Issues by state">
        {OPEN.map((state) => {
          const on = state === 'held' ? tab === 'held' : tab === 'moving' && picked.length === 1 && picked[0] === state
          return (
            <StatCell
              key={state}
              title={STATE_WORDS[state]}
              value={counts ? counts[state] : null}
              phase={phase}
              href={navTarget(
                linkOptions({
                  to: '/work',
                  search: ((prev: Record<string, unknown>) => ({
                    ...prev,
                    as: state === 'held' ? 'held' : undefined,
                    state: on || state === 'held' ? undefined : state,
                    reason: undefined,
                  })) as never,
                }),
              )}
            />
          )
        })}
      </StatGroup>
    </section>
  )
}
