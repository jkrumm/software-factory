import type { ThreadView } from '@software-factory/contract'
import { ArrowCounterClockwiseIcon } from '@phosphor-icons/react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { notify, useNow } from 'basalt-ui'
import { Button } from 'basalt-ui/ui/button'
import { Strip } from '@/components/overview/faults'
import { dropQueueNext } from '@/lib/api'
import { faultSteps } from '@/lib/faults'
import { readHeld } from '@/queries/threads'

type ChatMessage = ThreadView['messages'][number]

/** A line of the factory about what it did by itself: what became of its offer, or a fault's times, under it. */
export function TraceLine({ message }: { message: ChatMessage }) {
  const now = useNow(60_000)
  const client = useQueryClient()
  const offer = message.trace?.offer
  const fault = message.trace?.fault
  const takeBack = useMutation({
    mutationFn: () => dropQueueNext(`issue_${offer?.issue}`),
    onSuccess: async () => {
      notify('success', { message: 'Taken back' })
      await readHeld(client, message.thread)
    },
    onError: (error) => notify('error', { title: 'Not taken back', message: error.message }),
  })
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <p className="min-w-0 text-sm wrap-anywhere text-muted-foreground" data-testid="talk-note">
        {message.text}
        {offer?.became ? ` · ${offer.became}` : ''}
      </p>
      {offer && offer.became === null ? (
        <Button variant="secondary" size="sm" disabled={takeBack.isPending} onClick={() => takeBack.mutate()}>
          <ArrowCounterClockwiseIcon />
          Undo
        </Button>
      ) : null}
      {fault ? (
        <div className="@container w-full">
          <Strip steps={faultSteps(fault, now)} />
        </div>
      ) : null}
    </div>
  )
}
