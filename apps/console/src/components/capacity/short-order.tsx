import type { AccountsView, ShortOrderBody, ShortOrderView } from '@software-factory/contract'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { notify } from 'basalt-ui'
import { cn } from 'basalt-ui/core/cn'
import { ControlHome } from 'basalt-ui/controls'
import { Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { Status } from 'basalt-ui/ui/status'
import { Switch } from 'basalt-ui/ui/switch'
import { ArrowCounterClockwiseIcon, ArrowUpIcon } from '@phosphor-icons/react'
import { setShortOrder } from '@/lib/api'
import { ceilingWords, figureWords, firstStopWords, holdWords, movedUp, PURPOSE_ROWS } from '@/lib/short-order'

const QUIET = 'text-xs text-muted-foreground'
const OFF_WORDS = 'A short week no longer stops anything.'

/** What a change says once it is stored, with the body that takes it back. */
interface Change {
  body: ShortOrderBody
  back: ShortOrderBody
  words: string
}

/** Stores the order on the machine the accounts are read on; every change answers with a toast that takes it back. */
function useShortOrder() {
  const queryClient = useQueryClient()
  const store = useMutation({
    mutationFn: (body: ShortOrderBody) => setShortOrder(body),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['accounts'] }),
    onError: (error) => notify('error', { title: 'The order was not stored', message: error.message }),
  })
  return {
    busy: store.isPending,
    change: ({ body, back, words }: Change) =>
      store.mutate(body, {
        onSuccess: () =>
          notify('success', { message: words, key: 'short-order', undo: { revert: () => store.mutate(back) } }),
      }),
  }
}

/**
 * The order for short weeks: on or off, who stops first, and what that does. `old`: an old reading changes nothing, as the
 * machine that holds the order may not answer.
 */
export function ShortOrder({ short, old }: { short: ShortOrderView; old: boolean }) {
  const { busy, change } = useShortOrder()
  const held = old ? null : holdWords(short)
  const figure = figureWords(short.order)
  return (
    <Section title="What stops first">
      <div data-testid="short-order" className="grid gap-2 text-sm">
        <div className="flex items-center justify-between gap-3">
          <span className="whitespace-nowrap">Use this order</span>
          <ControlHome home="command">
            <Switch
              aria-label="Use this order"
              checked={short.on}
              disabled={old || busy}
              onCheckedChange={(on: boolean) =>
                change({ body: { on }, back: { on: !on }, words: on ? 'Work stops in this order again.' : OFF_WORDS })
              }
            />
          </ControlHome>
        </div>
        <ol aria-label="Who stops first" className={cn('grid gap-1', !short.on && 'text-muted-foreground')}>
          {short.order.map((purpose, index) => (
            <li key={purpose} className="flex min-h-8 items-center gap-3 pointer-coarse:min-h-11 pointer-coarse:pr-4">
              <span className="w-3 text-muted-foreground tabular-nums">{index + 1}</span>
              <span className="min-w-0 flex-1">{PURPOSE_ROWS[purpose]}</span>
              <span className="text-muted-foreground tabular-nums">at {short.ceilings[index]} %</span>
              {index === 0 ? <span aria-hidden="true" className="w-8" /> : null}
              {index === 0 || old ? null : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-basalt-hit=""
                  aria-label={`Move ${PURPOSE_ROWS[purpose]} up`}
                  disabled={busy}
                  onClick={() =>
                    change({
                      body: { order: movedUp(short.order, index) },
                      back: { order: short.order },
                      words: `${PURPOSE_ROWS[purpose]} moved up.`,
                    })
                  }
                >
                  <ArrowUpIcon />
                </Button>
              )}
            </li>
          ))}
        </ol>
        {held === null ? null : <Status tone="warn">{held}</Status>}
        <p className={QUIET}>{ceilingWords(old ? null : short.used_percent)}</p>
        {figure === null ? null : <p className={QUIET}>{figure}</p>}
      </div>
    </Section>
  )
}

/** The one line of news about the first time the order stopped something; Undo turns the order off. */
export function FirstStop({ view, now }: { view: AccountsView; now: Date }) {
  const { busy, change } = useShortOrder()
  const words = view.short_order ? firstStopWords(view.short_order, now) : null
  if (words === null) return null
  return (
    <p data-testid="subscriptions-news" className="flex flex-wrap items-center gap-x-3 text-sm">
      <span>{words}</span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={() => change({ body: { on: false }, back: { on: true }, words: OFF_WORDS })}
      >
        <ArrowCounterClockwiseIcon />
        Undo
      </Button>
    </p>
  )
}
