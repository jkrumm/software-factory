import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ThroughputModel } from '@software-factory/contract'

export type DeployDay = ThroughputModel['deploys']['days'][number]

const LINE = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ) (start|end) pid=(\d+)(.*)$/

/**
 * The days of `data/deploys.log` (one `start` and one `end` line per `scripts/deploy.sh`, by pid) that fall in
 * `[from, to)`, by the day each deploy ended (UTC), oldest first. A deploy that restarted the server carries
 * `unreachable_s=N` on its `end` line, the seconds from stopping the old process to `/health` at the new sha; one that
 * found its commit live says `skipped=live` and restarted nothing; an `end` from before the figure existed and with
 * `rc=0` counts as a restart whose length nobody measured. A `start` with no `end` yet is still running and not counted.
 */
export function deployDays(text: string, window: { from: Date; to: Date }): DeployDay[] {
  const days = new Map<string, DeployDay>()
  for (const line of text.split('\n')) {
    const match = LINE.exec(line)
    if (match?.[2] !== 'end') continue
    const [, at = '', , , rest = ''] = match
    const ended = new Date(at)
    if (ended < window.from || ended >= window.to) continue
    const rc = Number(/\brc=(\d+)/.exec(rest)?.[1] ?? 0)
    const seconds = /\bunreachable_s=(\d+)/.exec(rest)?.[1]
    const skipped = /\bskipped=live\b/.test(rest)
    const stopped = seconds !== undefined || (!skipped && rc === 0)
    const day = days.get(at.slice(0, 10)) ?? {
      day: at.slice(0, 10),
      deploys: 0,
      restarts: 0,
      skipped: 0,
      failed: 0,
      unreachableSeconds: 0,
      longestSeconds: 0,
    }
    day.deploys += 1
    if (skipped) day.skipped += 1
    if (rc !== 0) day.failed += 1
    if (stopped) day.restarts += 1
    if (seconds !== undefined) {
      day.unreachableSeconds += Number(seconds)
      day.longestSeconds = Math.max(day.longestSeconds, Number(seconds))
    }
    days.set(day.day, day)
  }
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day))
}

/** When each deploy in `[from, to)` whose `end` line says so in what follows its pid ended. */
function endsWhere(text: string, window: { from: Date; to: Date }, said: (rest: string) => boolean): Date[] {
  return text.split('\n').flatMap((line) => {
    const match = LINE.exec(line)
    if (match?.[2] !== 'end') return []
    const [, at = '', , , rest = ''] = match
    const ended = new Date(at)
    return ended >= window.from && ended < window.to && said(rest) ? [ended] : []
  })
}

const codeOf = (rest: string): number => Number(/\brc=(\d+)/.exec(rest)?.[1] ?? 0)

/** When each deploy in `[from, to)` that put a new commit live ended: `rc=0` and not `skipped=live`. */
export const releasesIn = (text: string, window: { from: Date; to: Date }): Date[] =>
  endsWhere(text, window, (rest) => codeOf(rest) === 0 && !/\bskipped=live\b/.test(rest))

/** When each deploy in `[from, to)` that stopped the server, failed and put the old release back ended. */
export const rollbacksIn = (text: string, window: { from: Date; to: Date }): Date[] =>
  endsWhere(text, window, (rest) => /\bunreachable_s=/.test(rest) && codeOf(rest) !== 0)

/** The text of the log under `dataDir`: empty where there is none; a log that cannot be read is an error, never no deploys. */
export async function readDeployLog(dataDir: string): Promise<string> {
  return readFile(join(dataDir, 'deploys.log'), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
}

/**
 * `deployDays` of the log under `dataDir`; a log that is not there (a dev server, a new host) has no days, and a log that
 * cannot be read is null: the caller says so, never shows no deploys.
 */
export async function readDeployDays(
  dataDir: string | undefined,
  window: { from: Date; to: Date },
): Promise<DeployDay[] | null> {
  if (!dataDir) return []
  const text = await readDeployLog(dataDir).catch(() => null)
  return text === null ? null : deployDays(text, window)
}
