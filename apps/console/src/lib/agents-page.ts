// The Agents section of the Factory page, as pure functions over `GET /v1/agents`. Nothing here fetches or draws.
import type { AgentRow, AgentsModel } from '@software-factory/contract'
import { format } from './format.ts'

export interface AgentLine {
  agent: string
  /** the loop or member in words */
  name: string
  filed: number
  shipped: number
  dropped: number
  open: number
  /** "2 of 5" noise over closed, "–" when none closed */
  noise: string
  /** what the figure means for this row, said on hover: the share, or why there is none */
  noiseHint: string
  ownerActs: number
  /** "$12", "–" when the cost cannot be read */
  cost: string
  /** why there is no price; null with one */
  costHint: string | null
}

export interface AgentsView {
  /** the agents that filed, the most first as the read orders them */
  rows: AgentLine[]
  /** the names of the agents that filed nothing in the window */
  quiet: string[]
  filed: number
  shipped: number
  days: number
}

/** "queue-manager" reads "Queue Manager"; a loop is lower case ("hygiene"). */
export function agentName(row: Pick<AgentRow, 'agent' | 'kind'>): string {
  if (row.kind === 'loop') return row.agent
  return row.agent
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

function lineOf(row: AgentRow): AgentLine {
  const closed = row.shipped + row.dropped
  return {
    agent: row.agent,
    name: agentName(row),
    filed: row.filed,
    shipped: row.shipped,
    dropped: row.dropped,
    open: row.open,
    noise: row.share === null ? '–' : `${row.noise} of ${closed}`,
    noiseHint:
      row.share === null
        ? 'Nothing it filed has closed yet.'
        : `${Math.round(row.share * 100)} % of what it filed and closed.`,
    ownerActs: row.ownerActs,
    cost: row.dollars === null ? '–' : `$${format.number(row.dollars, { digits: 0 })}`,
    costHint: row.dollars === null ? 'The price of its lead sessions could not be read.' : null,
  }
}

export function agentsView(model: AgentsModel): AgentsView {
  const filing = model.agents.filter((row) => row.filed > 0)
  return {
    rows: filing.map(lineOf),
    quiet: model.agents.filter((row) => row.filed === 0).map(agentName),
    filed: filing.reduce((sum, row) => sum + row.filed, 0),
    shipped: filing.reduce((sum, row) => sum + row.shipped, 0),
    days: model.days,
  }
}
