import { CHAT_EFFORTS, CHAT_TIERS } from '@software-factory/contract'
import { useQuery } from '@tanstack/react-query'
import type { ModelPickerProps } from 'basalt-ui/ai'
import { choiceOf, ModelChoice } from '@/lib/chat-model'
import { threadTiersQuery } from '@/queries/threads'

const EFFORT_WORDS: Record<(typeof CHAT_EFFORTS)[number], string> = { low: 'Low', medium: 'Medium', high: 'High' }
const FACTORY = "the factory's choice"

/**
 * The box's model picker ("Opus, medium"): the tiers and efforts the server offers, the factory's own marked. `value` is
 * his choice, null the factory's; `note` says what a change does.
 */
export function useModelPicker(
  value: ModelChoice | null,
  note: string,
  onPick: (choice: ModelChoice | null) => void,
): ModelPickerProps {
  const tiers = useQuery(threadTiersQuery)
  const offer = tiers.data
  if (!offer)
    return {
      'aria-label': 'Model',
      placeholder: tiers.isError ? 'Model not read' : 'Model',
      disabled: true,
      options: [],
    }
  const factory = ModelChoice.safeParse({ tier: offer.default.tier, effort: offer.default.effort })
  const shown = value ?? (factory.success ? factory.data : null)
  const pick = (picked: { tier?: string | undefined; effort?: string | undefined }) => {
    const next = ModelChoice.safeParse({ ...shown, ...picked })
    if (next.success) onPick(choiceOf(next.data, offer.default))
  }
  return {
    'aria-label': 'Model',
    options: [
      {
        label: 'Who you talk to',
        options: offer.tiers.map((tier) => ({
          value: tier.tier,
          label: tier.name,
          description: tier.unavailable ?? tier.line,
        })),
      },
    ],
    value: shown?.tier ?? null,
    onValueChange: (tier: string | null) => pick({ tier: CHAT_TIERS.find((one) => one === tier) }),
    proposed: { value: offer.default.tier, label: FACTORY },
    effort: {
      label: 'How long it thinks',
      options: offer.efforts.map((effort) => ({ value: effort, label: EFFORT_WORDS[effort] })),
      value: shown?.effort ?? null,
      onValueChange: (effort) => pick({ effort: CHAT_EFFORTS.find((one) => one === effort) }),
      proposed: { value: offer.default.effort, label: FACTORY },
    },
    note,
  }
}
