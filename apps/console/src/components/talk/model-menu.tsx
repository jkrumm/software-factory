import { CaretDownIcon } from '@phosphor-icons/react'
import { CHAT_EFFORTS, CHAT_TIERS } from '@software-factory/contract'
import { useQuery } from '@tanstack/react-query'
import { Button } from 'basalt-ui/ui/button'
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from 'basalt-ui/ui/menu'
import { choiceOf, ModelChoice } from '@/lib/chat-model'
import { threadTiersQuery } from '@/queries/threads'

const EFFORT_WORDS: Record<(typeof CHAT_EFFORTS)[number], string> = { low: 'Low', medium: 'Medium', high: 'High' }

function Choice({ value, name, line, factory }: { value: string; name: string; line?: string; factory: boolean }) {
  return (
    <MenuRadioItem value={value}>
      <span className="flex min-w-0 flex-1 flex-col text-start">
        <span className="flex flex-wrap items-baseline gap-x-2">
          {name}
          {factory ? <span className="text-xs text-muted-foreground">the factory's choice</span> : null}
        </span>
        {line === undefined ? null : <span className="text-xs text-muted-foreground">{line}</span>}
      </span>
    </MenuRadioItem>
  )
}

/**
 * The model of a chat in words ("Opus, medium"), opening the tiers and efforts the server offers. `value` is his choice,
 * null the factory's own; `note` says what a change does.
 */
export function ModelMenu({
  value,
  note,
  onPick,
}: {
  value: ModelChoice | null
  note: string
  onPick: (choice: ModelChoice | null) => void
}) {
  const tiers = useQuery(threadTiersQuery)
  const offer = tiers.data
  if (!offer)
    return (
      <Button variant="ghost" size="sm" disabled>
        {tiers.isError ? 'Model not read' : 'Model'}
      </Button>
    )
  const factory = ModelChoice.safeParse({ tier: offer.default.tier, effort: offer.default.effort })
  const shown = value ?? (factory.success ? factory.data : null)
  const tierName = offer.tiers.find((one) => one.tier === shown?.tier)?.name
  const words = tierName === undefined ? offer.default.name : `${tierName}, ${shown?.effort}`
  const pick = (picked: { tier?: string | undefined; effort?: string | undefined }) => {
    const next = ModelChoice.safeParse({ ...shown, ...picked })
    if (next.success) onPick(choiceOf(next.data, offer.default))
  }
  return (
    <Menu>
      <MenuTrigger render={<Button variant="ghost" size="sm" aria-label={`Model: ${words}`} />}>
        {words}
        <CaretDownIcon aria-hidden />
      </MenuTrigger>
      <MenuContent aria-label="Model" align="end" className="w-72">
        <MenuRadioGroup
          value={shown?.tier ?? ''}
          onValueChange={(tier: string) => pick({ tier: CHAT_TIERS.find((one) => one === tier) })}
        >
          {offer.tiers.map((tier) => (
            <Choice
              key={tier.tier}
              value={tier.tier}
              name={tier.name}
              line={tier.unavailable ?? tier.line}
              factory={tier.tier === offer.default.tier}
            />
          ))}
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuRadioGroup
          value={shown?.effort ?? ''}
          onValueChange={(effort: string) => pick({ effort: CHAT_EFFORTS.find((one) => one === effort) })}
        >
          <MenuGroup label="Effort">
            {offer.efforts.map((effort) => (
              <Choice
                key={effort}
                value={effort}
                name={EFFORT_WORDS[effort]}
                factory={effort === offer.default.effort}
              />
            ))}
          </MenuGroup>
        </MenuRadioGroup>
        <MenuSeparator />
        <p className="px-2 py-1.5 text-xs text-muted-foreground">{note}</p>
      </MenuContent>
    </Menu>
  )
}
