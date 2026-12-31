import { MagnifyingGlassIcon } from '@phosphor-icons/react'
import { useNow } from 'basalt-ui'
import { ControlHome } from 'basalt-ui/controls'
import { EmptyState } from 'basalt-ui/page'
import { Input } from 'basalt-ui/ui/input'
import { useState } from 'react'
import { Loading } from '@/components/loading'
import { Answer, Missing, Page, PageHead } from '@/components/page'
import { ChatsList } from '@/components/talk/chats-list'
import { NewChat } from '@/components/talk/new-chat'
import { talkGroups } from '@/lib/chats-page'
import { JUST_TALK } from '@/lib/for-picker'
import { CHATS_OFF } from '@/lib/talk'
import { SEARCH_MIN } from '@/queries/library'
import { useAllThreads, useThreadSearch } from '@/queries/threads'

const MINUTE_MS = 60_000

/** `/chats/talk`: the page of "Just talk", the box that begins one and every talk there is. */
export function TalkPage() {
  const view = useAllThreads().data
  const [words, setWords] = useState('')
  const search = useThreadSearch(words)
  const now = new Date(useNow(MINUTE_MS))
  if (view?.on.length === 0)
    return (
      <Page>
        <PageHead title={JUST_TALK} />
        <Missing says="Chats are off" why={CHATS_OFF} />
      </Page>
    )
  const searching = words.trim() !== ''
  const found = new Set(words.trim().length >= SEARCH_MIN ? (search.data?.results.map((hit) => hit.thread) ?? []) : [])
  const groups = view ? talkGroups(view.threads, { words, found, now }) : []
  return (
    <Page>
      <PageHead title={JUST_TALK}>
        {/* over the column below, as drawn */}
        <div className="mx-auto w-full max-w-180">
          <Answer sentence={JUST_TALK} />
        </div>
      </PageHead>
      <div className="mx-auto flex w-full max-w-180 min-w-0 flex-col gap-4">
        <NewChat open placeholder="Ask, think, look something up" />
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <ControlHome home="picker">
            <Input
              aria-label="Find a word"
              placeholder="Find a word"
              autoComplete="off"
              className="w-64"
              value={words}
              onValueChange={setWords}
              start={MagnifyingGlassIcon}
            />
          </ControlHome>
          <span className="text-xs text-muted-foreground">also in what was said and in notes</span>
        </div>
        {search.isError && searching ? (
          <p className="text-sm text-muted-foreground">The search is away: only titles and lines are searched.</p>
        ) : null}
        {!view ? (
          <Loading height={240} />
        ) : groups.length > 0 ? (
          <ChatsList groups={groups} on={view.on} talks />
        ) : search.isFetching ? null : (
          <EmptyState tier="line" cause={searching ? 'No talk has this.' : 'What you write above starts one.'} />
        )}
      </div>
    </Page>
  )
}
