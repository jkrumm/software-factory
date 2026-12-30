import type { SessionStory } from '@software-factory/contract'
import { sleep } from './stream.ts'

/** The story of a working agent is looked at this often: the same pace a page read it at. */
const LOOK_MS = 1_000
const BEAT_MS = 5_000

export type StoryFrame = { type: 'story'; story: SessionStory } | { type: 'beat' }

export const encodeStoryFrame = (frame: StoryFrame): string =>
  `event: ${frame.type}\ndata: ${JSON.stringify(frame.type === 'story' ? frame.story : {})}\n\n`

/** What a story says beside its entries: the frame goes out when it moves or an entry is new. */
const markOf = ({ entries: _entries, ...rest }: SessionStory): string => JSON.stringify(rest)

/**
 * A story as it grows, from the entry behind `after`, so an open page asks for nothing while its agent works. The first
 * frame goes out at once. It ends when `signal` aborts or the story cannot be read: the page reads by itself then.
 */
export async function* followStory(input: {
  /** null: the story could not be read */
  read: (after: number | null) => Promise<SessionStory | null>
  after: number | null
  signal: AbortSignal
  lookMs?: number
  beatMs?: number
}): AsyncGenerator<StoryFrame> {
  const { read, signal } = input
  const lookMs = input.lookMs ?? LOOK_MS
  const beatMs = input.beatMs ?? BEAT_MS
  let after = input.after
  let mark = ''
  let beatAt = -Infinity
  while (!signal.aborted) {
    if (Date.now() - beatAt >= beatMs) {
      yield { type: 'beat' }
      beatAt = Date.now()
    }
    const story = await read(after)
    if (!story) return
    const next = markOf(story)
    if (story.entries.length > 0 || next !== mark) {
      yield { type: 'story', story }
      mark = next
      after = story.entries.at(-1)?.n ?? after
    }
    // behind a known entry `more` means later ones are waiting
    if (story.more && story.entries.length > 0 && input.after !== null) continue
    await sleep(Math.min(lookMs, beatMs), signal)
  }
}
