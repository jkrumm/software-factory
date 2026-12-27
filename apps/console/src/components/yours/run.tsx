import type { ErrandPushReply } from '@software-factory/contract'
import { PlayIcon } from '@phosphor-icons/react'
import { useMutation } from '@tanstack/react-query'
import { Button } from 'basalt-ui/ui/button'
import { pushErrand } from '@/lib/api'

const SAID: Record<ErrandPushReply['outcome'], string> = {
  shown: 'The dialog is on the MacBook.',
  not_reached: 'The MacBook did not answer.',
  locked: 'The MacBook is locked: sign in there and press Run again.',
}

/** His Run at the command's step: the dialog on the MacBook, and what came of pressing it. */
export function RunCommand({ errandId }: { errandId: string }) {
  const run = useMutation({ mutationFn: () => pushErrand(errandId) })
  return (
    <>
      <Button size="sm" variant="primary" disabled={run.isPending} loading={run.isPending} onClick={() => run.mutate()}>
        <PlayIcon />
        Run
      </Button>
      {run.data || run.error ? (
        <output className="basis-full text-sm text-muted-foreground">
          {run.data
            ? SAID[run.data.outcome]
            : 'It could not be run: it ran already, or its dialog may be open on the MacBook.'}
        </output>
      ) : null}
    </>
  )
}
