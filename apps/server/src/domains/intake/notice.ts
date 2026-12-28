import { whenWords } from '@software-factory/contract'
import type { UnroutedRow } from './ports.ts'

const MESSAGE_MAX = 600
const NAME_MAX = 120

/** What the owner reads, once per outage, about a monitor that is down with no route and no repo to put it in. */
export function monitorNotice(row: UnroutedRow, downSince: Date): { summary: string; detail: string } {
  const name = row.monitor.slice(0, NAME_MAX)
  const at = whenWords(downSince)
  return {
    summary: `Monitor down with no repo, you must act: ${name}`,
    detail: [
      `${name} from ${row.source} has been down since ${at}, and no lead is working on it because there is no door route or repo for it.`,
      `Last message: ${row.lastTitle.slice(0, MESSAGE_MAX)}`,
      'Fix what is down, or give the monitor a repo with `factory door route-set`.',
      'This request closes by itself when the monitor is up again.',
    ].join('\n'),
  }
}
