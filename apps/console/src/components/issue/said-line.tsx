import type { ChangeEntry } from '@/lib/change-entry'

/** What its agent said last, with its time: the same on a change's page and in its panel. */
export function SaidLine({ said }: { said: ChangeEntry['said'] }) {
  if (!said) return null
  return (
    <div className="flex flex-col gap-1">
      <p className="wrap-anywhere">{said.words}</p>
      <p className="text-xs text-muted-foreground">{`Its agent, ${said.at}`}</p>
    </div>
  )
}
