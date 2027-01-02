import type { ThreadListItemView } from '@software-factory/contract'
import { CheckIcon } from '@phosphor-icons/react'
import { chatActs } from '@/lib/acts'
import { useActs } from './context'

/** The check at a finished chat's left: the row's sign as a button that puts it away, with the menu's own act. */
export function usePutAway() {
  const acts = useActs()
  return (chat: ThreadListItemView) => {
    const act = chatActs({ ...chat, installed: false }).find((one) => one.id === 'put-away')
    return act
      ? { icon: CheckIcon, label: act.label, onPress: () => acts.run(act, { kind: 'chat', thread: chat.thread }) }
      : undefined
  }
}
