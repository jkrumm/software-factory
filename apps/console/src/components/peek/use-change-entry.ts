import { useQuery } from '@tanstack/react-query'
import { useNow } from 'basalt-ui'
import { changeEntry } from '@/lib/change-entry'
import { useIssue } from '@/queries/detail'
import { atWorkQuery, queueQuery } from '@/queries/now'

/** One change as its panel says it, from the reads the pages share; `entry` is null while the change is read. */
export function useChangeEntry(id: string | null) {
  const now = useNow(30_000)
  const { data: issue } = useIssue(id ?? '', id !== null)
  const queued = issue?.state === 'queued' || issue?.state === 'settling'
  const queue = useQuery({ ...queueQuery, enabled: queued })
  const work = useQuery({ ...atWorkQuery, enabled: issue?.state === 'working' || issue?.state === 'watching' })
  const entry = issue
    ? changeEntry({
        issue,
        agent: work.data?.agents.find((one) => one.issue === issue.ref),
        until: work.data?.proving.find((one) => one.issue === issue.ref)?.until,
        queued: queue.data?.entries?.find((one) => one.issue === issue.ref),
        now,
      })
    : null
  // a change drawn without its agent or queue line must say that the line was not read
  const unread = (queued && queue.isError && !queue.data) || (work.isError && !work.data)
  return { issue, entry, now, unread }
}
