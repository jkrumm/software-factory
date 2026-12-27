import { NewChat } from '@/components/talk/new-chat'

/** The writing box at the foot of the right column: the new chat's own, so its draft stays. */
export function OverviewBox() {
  return <NewChat placeholder="Ask, or say what you want" />
}
