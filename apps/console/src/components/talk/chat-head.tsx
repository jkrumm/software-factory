import type { ThreadView } from '@software-factory/contract'
import type { ReactNode } from 'react'
import { ThingMore } from '@/components/acts/thing-more'
import { Answer } from '@/components/page'

/** Where a chat stands, as a sentence with its line of facts: the server's own words, and the products it is about. */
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
  return (
    <div
      className="flex min-w-0 items-start gap-2 px-3 py-2 pointer-coarse:gap-3 pointer-coarse:pt-3"
      data-testid="talk-head"
      data-shot="talk-head"
    >
      <div className="min-w-0 flex-1">
        <Answer
          sentence={chat.head ?? chat.sentence ?? chat.title}
          facts={[chat.headFacts ?? chat.sentence, products, chat.endedAt === null ? null : 'Ended'].filter(Boolean)}
        />
      </div>
      {acts}
      <ThingMore thing={{ kind: 'chat', thread }} label="Chat actions" />
    </div>
  )
}
