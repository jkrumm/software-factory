import type { AccountRow } from '@software-factory/contract'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from 'basalt-ui/ui/button'
import { Status } from 'basalt-ui/ui/status'
import { clearAccountMode, setAccountMode } from '@/lib/api'
import { EXPIRIES, type ExpiryChoice, type Intent, INTENT_LABELS, intentBody } from '@/lib/accounts'

/** Setting and clearing an account's mode, with what the API said back; both read the accounts again. */
export function useSteer(account: AccountRow) {
  const queryClient = useQueryClient()
  const refetch = () => queryClient.invalidateQueries({ queryKey: ['accounts'] })
  const set = useMutation({
    mutationFn: async ({ intent, choice, model }: { intent: Intent; choice: ExpiryChoice; model: string }) => {
      const body = intentBody(intent, choice, new Date(), model)
      if (body === null) throw new Error('Name the model to hold the account for.')
      return setAccountMode(account.id, body)
    },
    onSuccess: refetch,
  })
  const clear = useMutation({ mutationFn: () => clearAccountMode(account.id), onSuccess: refetch })
  return {
    busy: set.isPending || clear.isPending,
    error: set.error ?? clear.error,
    set: (intent: Intent, choice: ExpiryChoice = EXPIRIES[intent][0], model = '') => {
      clear.reset()
      set.mutate({ intent, choice, model })
    },
    clear: () => {
      set.reset()
      clear.mutate()
    },
  }
}

const MODE_INTENT = { drain: 'fill-first', paused: 'pause' } as const

/**
 * The two intents an account takes most, as buttons on its row, with each one's default expiry. The button of the mode
 * the owner set by hand reads "Back to normal" and clears it; the other expiries and Hold for a model are in the detail.
 */
export function RowSteer({ account }: { account: AccountRow }) {
  const steer = useSteer(account)
  const byHand = account.mode.source === 'override' ? account.mode.kind : 'normal'
  const button = (kind: 'drain' | 'paused') => {
    const intent = MODE_INTENT[kind]
    const active = byHand === kind
    const label = active ? 'Back to normal' : INTENT_LABELS[intent]
    return (
      <Button
        key={kind}
        type="button"
        size="sm"
        variant={active ? 'ghost' : 'secondary'}
        disabled={steer.busy}
        aria-label={`${label} ${account.id}`}
        onClick={(event) => {
          event.stopPropagation()
          if (active) steer.clear()
          else steer.set(intent)
        }}
      >
        {label}
      </Button>
    )
  }
  return (
    <div className="flex flex-col items-start gap-1">
      <div className="flex flex-wrap gap-2">
        {button('drain')}
        {button('paused')}
        {byHand === 'reserve' ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={steer.busy}
            aria-label={`Back to normal ${account.id}`}
            onClick={(event) => {
              event.stopPropagation()
              steer.clear()
            }}
          >
            Back to normal
          </Button>
        ) : null}
      </div>
      {steer.error ? (
        <div role="alert" className="whitespace-normal">
          <Status tone="bad">{steer.error.message}</Status>
        </div>
      ) : null}
    </div>
  )
}
