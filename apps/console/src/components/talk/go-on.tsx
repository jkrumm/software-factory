import type { ThreadListItemView } from '@software-factory/contract'
import { useNow } from 'basalt-ui'
import { Section } from 'basalt-ui/page'
import { ChatRow } from '@/components/talk/chat-rail'
import { goOnWith } from '@/lib/chat-rail'

/** The three open chats that wait on him or move, under the box that begins a new one. */
export function GoOn({ threads }: { threads: readonly ThreadListItemView[] }) {
  const now = new Date(useNow(60_000))
  const rows = goOnWith(threads)
  if (rows.length === 0) return null
  return (
    <Section title="Go on with">
      <div className="flex min-w-0 flex-col gap-1">
        {rows.map((chat) => (
          <ChatRow key={chat.thread} chat={chat} current={false} oneLine={false} large now={now} />
        ))}
      </div>
    </Section>
  )
}
