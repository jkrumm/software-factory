import type { ThreadView } from '@software-factory/contract'
import type { ReactNode } from 'react'
import { ThingMore } from '@/components/acts/thing-more'
import { isTalk } from '@/lib/chats-page'

/** Where a chat stands in one line: the server's head (a talk has none: its title), what is wrong, the products it is about and its menu. */
export function ChatHead({
  thread,
  chat,
  products,
  acts,
}: {
  thread: number
  chat: ThreadView
  products: string
  /** what stands before the menu where no tab row holds it */
  acts?: ReactNode
}) {
  const wrong = [chat.headWrong, chat.endedAt === null ? null : 'Ended'].filter(Boolean).join(', ')
  return (
    <div className="flex h-14 min-w-0 shrink-0 items-center gap-3 px-3" data-testid="talk-head" data-shot="talk-head">
      <p className="flex min-w-0 flex-1 items-baseline gap-3">
        <span className="min-w-0 truncate text-lg font-semibold tracking-tight">
          {isTalk(chat) ? chat.title : (chat.head ?? chat.sentence ?? chat.title)}
        </span>
        {wrong ? <span className="shrink-0 text-sm text-muted-foreground">{wrong}</span> : null}
      </p>
      <span className="max-w-72 min-w-0 truncate text-sm text-muted-foreground @max-regular:hidden">{products}</span>
      {acts}
      <ThingMore thing={{ kind: 'chat', thread }} label="Chat actions" />
    </div>
  )
}
