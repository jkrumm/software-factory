import { PushPinIcon, PushPinSlashIcon } from '@phosphor-icons/react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from 'basalt-ui/ui/button'
import { Status } from 'basalt-ui/ui/status'
import { pinCollection } from '@/lib/api'
import type { Collection } from '@/lib/artifacts'

/** The owner's pin and unpin of a collection; the list refetches when it lands, and a refusal shows beside the button. */
export function PinButton({ collection }: { collection: Collection }) {
  const queryClient = useQueryClient()
  const pinned = collection.pinnedAt !== null
  const write = useMutation({
    mutationFn: () => pinCollection(collection.id, !pinned),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['artifact-collections'] }),
  })
  const Pin = pinned ? PushPinSlashIcon : PushPinIcon
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={write.isPending}
        aria-label={`${pinned ? 'Unpin' : 'Pin'} ${collection.title}`}
        onClick={() => write.mutate()}
      >
        <Pin aria-hidden="true" />
        {pinned ? 'Unpin' : 'Pin'}
      </Button>
      {write.error ? (
        <Status tone="bad" role="alert">
          {write.error.message}
        </Status>
      ) : null}
    </>
  )
}
