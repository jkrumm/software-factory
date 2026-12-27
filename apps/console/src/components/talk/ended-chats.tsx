import { MagnifyingGlassIcon } from '@phosphor-icons/react'
import { useNow } from 'basalt-ui'
import { ControlHome } from 'basalt-ui/controls'
import { Section } from 'basalt-ui/page'
import { Button } from 'basalt-ui/ui/button'
import { Input } from 'basalt-ui/ui/input'
import { useState } from 'react'
import { ChatRow } from '@/components/talk/chat-rail'
import { useEndedThreads } from '@/queries/threads'

const PAGE = 20
const MINUTE_MS = 60_000

/** Every chat that ended, the last one first, found by its title or the first line of its ending. */
export function EndedChats() {
  const view = useEndedThreads().data
  const [query, setQuery] = useState('')
  const [shown, setShown] = useState(PAGE)
  const now = new Date(useNow(MINUTE_MS))
  const ended = (view?.threads ?? [])
    .filter((chat) => chat.endedAt !== null)
    .toSorted((a, b) => Date.parse(b.endedAt ?? '') - Date.parse(a.endedAt ?? ''))
  if (ended.length === 0) return null
  const wanted = query.trim().toLowerCase()
  const found = ended.filter((chat) => `${chat.title} ${chat.sentence}`.toLowerCase().includes(wanted))
  return (
    <Section title="Ended">
      <div className="flex min-w-0 flex-col gap-2" data-testid="ended-chats" data-shot="ended-chats">
        <ControlHome home="picker">
          <Input
            aria-label="Search ended chats"
            placeholder="Search ended chats"
            autoComplete="off"
            value={query}
            onValueChange={(text) => {
              setQuery(text)
              setShown(PAGE)
            }}
            start={MagnifyingGlassIcon}
          />
        </ControlHome>
        {found.slice(0, shown).map((chat) => (
          <ChatRow key={chat.thread} chat={chat} current={false} oneLine={false} large now={now} />
        ))}
        {found.length === 0 ? <p className="text-sm text-muted-foreground">No ended chat says that.</p> : null}
        {found.length > shown ? (
          <Button variant="ghost" size="sm" data-basalt-hit="" onClick={() => setShown(shown + PAGE)}>
            Show more
          </Button>
        ) : null}
      </div>
    </Section>
  )
}
