import { Section } from 'basalt-ui/page'
import { Alert } from 'basalt-ui/ui/alert'
import { useState } from 'react'
import { NeedDetail } from '@/components/needs/card'
import { Skeleton } from '@/components/kit/skeleton'
import { useNeeds, useOpenIssueCards } from '@/queries/needs'

/** One item that waits on the owner, in the peek: the card Needs you shows, with its answer. */
export function NeedPeek({ id }: { id: string }) {
  const needs = useNeeds()
  const cards = useOpenIssueCards()
  const [sent, setSent] = useState<string | null>(null)
  const item = needs.data?.items.find((entry) => entry.id === id)
  const title = cards.data?.issues.find((card) => card.ref === item?.issue)?.title ?? null
  return (
    <div className="flex min-w-0 flex-col gap-4 px-4 pt-2 pb-8">
      {sent ? <Alert tone="neutral">{sent}</Alert> : null}
      {item ? (
        <Section title={item.title}>
          <NeedDetail key={item.id} item={item} issueTitle={title} onSent={setSent} />
        </Section>
      ) : needs.data ? (
        sent ? null : (
          <Alert tone="neutral">That one is already answered.</Alert>
        )
      ) : needs.error ? (
        <Alert tone="neutral">What waits on you could not be read. The page retries by itself.</Alert>
      ) : (
        <Skeleton height={240} />
      )}
    </div>
  )
}
