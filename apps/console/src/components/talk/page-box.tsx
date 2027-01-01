import { usePhone } from 'basalt-ui/page'
import { use } from 'react'
import { useChatsOn } from '@/components/talk/ask-about'
import { NewChat } from '@/components/talk/new-chat'
import { PaneContext } from '@/lib/pane'

/**
 * The writing box at the foot of a page: it begins a chat about what is shown, with its own words for it. A room beside a
 * chat has that chat's box already, and with chats off there is none. It rests on one line, except on a phone, where
 * that line cuts its words and drops "For": there it stands open.
 */
export function PageBox({ hint, about, of }: { hint: string; about: string; of?: string | null | undefined }) {
  const chatsOn = useChatsOn()
  const phone = usePhone()
  if (use(PaneContext) !== null || !chatsOn) return null
  return (
    <div data-testid="page-box" data-foot-box="" className="sticky bottom-0 z-bar w-full bg-surface pt-4 pb-2">
      <div className="mx-auto w-full max-w-prose">
        <NewChat fold={!phone} placeholder={hint} about={about} of={of} />
      </div>
    </div>
  )
}
