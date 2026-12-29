import type { FlowListKey } from '@software-factory/contract'
import { linkOptions } from '@tanstack/react-router'
import { flowFilters } from './filters.ts'

/** The list behind a count of Flow. */
export const listLink = (of: FlowListKey) => linkOptions({ to: '/work/flow', ...flowFilters.field.list.link(of) })

/** The panel of a standing agent. */
export const agentLink = (id: string) => linkOptions({ to: '/work/flow', ...flowFilters.field.agent.link(id) })
