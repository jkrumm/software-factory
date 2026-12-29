import type { ThreadView } from '@software-factory/contract'
import { Answer } from '@/components/page'
import { ChatMoreButton } from '@/components/talk/chat-menu'

/** Where a chat stands, as a sentence with its line of facts: the server's own words, and the products it is about. */
export function ChatHead({ thread, chat, products }: { thread: number; chat: ThreadView; products: string }) {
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
      <ChatMoreButton
        chat={{
          thread,
          title: chat.title,
          product: chat.product,
          newProduct: chat.newProduct,
          pinned: chat.pinned,
          ended: chat.endedAt !== null,
        }}
      />
    </div>
  )
}
