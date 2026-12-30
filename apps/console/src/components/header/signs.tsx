import { Meter } from 'basalt-ui/ui/meter'
import { cn } from 'basalt-ui/core/cn'
import type { HeaderForm } from '@/lib/header-form'
import { highest, type Sign } from '@/lib/header-status'
import { whole } from '@/lib/places'

function Full({ signs }: { signs: readonly Sign[] }) {
  return signs.map((sign) => (
    <span
      key={sign.key}
      data-sign={sign.key}
      data-state={sign.state ?? 'read'}
      className="block w-16 shrink-0 text-left"
    >
      <Meter
        size="sm"
        name={sign.name}
        sentence={sign.sentence}
        value={sign.value}
        max={sign.max}
        target={sign.target}
        state={sign.state}
        format={whole}
      />
    </span>
  ))
}

/** The narrow form of a group: upright bars, and on a tablet its highest figure. */
function Upright({ signs, figure }: { signs: readonly Sign[]; figure: boolean }) {
  const top = highest(signs)
  return (
    <span className="inline-flex items-center gap-1">
      {signs.map((sign) => (
        <span key={sign.key} data-sign={sign.key} data-state={sign.state ?? 'read'} className="inline-flex">
          <Meter
            size="sm"
            upright
            sentence={sign.sentence}
            value={sign.value}
            max={sign.max}
            target={sign.target}
            state={sign.state}
          />
        </span>
      ))}
      {figure ? (
        <span
          aria-hidden="true"
          className={cn('w-7 text-left text-xs tabular-nums', top === null && 'text-muted-foreground')}
        >
          {top === null ? '—' : whole(top)}
        </span>
      ) : null}
    </span>
  )
}

/** The accounts, a line, the machines. Every sign keeps its width, so nothing moves while figures change. */
export function Signs({
  accounts,
  machines,
  form,
}: {
  accounts: readonly Sign[]
  machines: readonly Sign[]
  form: HeaderForm
}) {
  const line = <span aria-hidden="true" className="h-5 w-px shrink-0 bg-border" />
  if (form === 'full')
    return (
      <>
        <Full signs={accounts} />
        {line}
        <Full signs={machines} />
      </>
    )
  return (
    <>
      <Upright signs={accounts} figure={form === 'groups'} />
      {line}
      <Upright signs={machines} figure={form === 'groups'} />
    </>
  )
}
