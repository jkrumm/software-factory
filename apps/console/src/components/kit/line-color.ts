import { groupTokens } from 'basalt-ui/tokens'
import { SERIES } from '@/components/kit/series'
import { ALL } from '@/lib/account-lines'
import tokens from '@/basalt.tokens'

const SLOTS = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 's8'] as const
const VARS = groupTokens('console', tokens.series.console)

/** An account keeps its colour by its name, not by where its row stands. */
const slotOf = (id: string, ids: readonly string[]) => SLOTS[ids.toSorted().indexOf(id) % SLOTS.length] ?? 's1'

/** The colour of one line of the Subscriptions chart; all together is the ink. */
export const lineColor = (id: string, ids: readonly string[]) =>
  id === ALL ? SERIES.ink : tokens.series.console[slotOf(id, ids)]

/** The same colour for a mark in the page. */
export const lineInk = (id: string, ids: readonly string[]): string =>
  id === ALL ? 'var(--basalt-ink)' : VARS[slotOf(id, ids)]
