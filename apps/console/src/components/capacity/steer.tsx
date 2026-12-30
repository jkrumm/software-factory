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

/** A row's one steer: Fill first, or Back to normal over a mode the owner set by hand. */
export function useRowSteer(account: AccountRow) {
  const steer = useSteer(account)
  const hand = account.mode.source === 'override' && account.mode.kind !== 'normal'
  return {
    busy: steer.busy,
    error: steer.error,
    hand,
    label: hand ? 'Back to normal' : INTENT_LABELS['fill-first'],
    act: () => (hand ? steer.clear() : steer.set('fill-first')),
  }
}

/**
 * Fill first on an account's row, with its default expiry. A mode the owner set by hand reads "Back to normal" instead and
 * is cleared by it; Pause, the other expiries and Hold for a model are in the detail.
 */
export function RowSteer({ account }: { account: AccountRow }) {
  const steer = useRowSteer(account)
  const { hand, label } = steer
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        type="button"
        size="sm"
        variant={hand ? 'ghost' : 'secondary'}
        disabled={steer.busy}
        aria-label={`${label} ${account.id}`}
        onClick={(event) => {
          event.stopPropagation()
          steer.act()
        }}
      >
        {label}
      </Button>
      {steer.error ? (
        <div role="alert" className="whitespace-normal">
          <Status tone="bad">{steer.error.message}</Status>
        </div>
      ) : null}
    </div>
  )
}
