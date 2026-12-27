import { shotState } from 'basalt-ui/data'
import { useState } from 'react'
import { useNeeds } from '@/queries/needs'
import { useYours } from '@/queries/yours'

/**
 * The reads both frames of Yours draw, the page and the drawer: the list, and for an open id its matter with the items
 * behind it (from the read of Needs you, whose bodies the matter draws).
 */
export function useOpenMatter(openId: string | undefined, alsoIds: readonly string[] = []) {
  const yours = shotState(useYours())
  const needs = useNeeds()
  // a snapshot restored from storage may be older than the item: say it is settled only on data fetched since it opened
  const [openedAt] = useState(() => Date.now())
  const { data } = yours
  const matter =
    openId === undefined
      ? undefined
      : [openId, ...alsoIds]
          .map((id) => [...(data?.matters ?? []), ...(data?.later ?? [])].find((one) => one.ids.includes(id)))
          .find((one) => one !== undefined)
  const items = (needs.data?.items ?? []).filter((item) => matter?.ids.includes(item.id))
  const unknown = data !== undefined && openId !== undefined && yours.dataUpdatedAt >= openedAt && matter === undefined
  return { yours, matter, items, unknown }
}
