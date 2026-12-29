import { type SideTab, TALK_TABS, type TalkTab } from './talk'
import type { MarkView, ShippedLine, ThreadState } from '@software-factory/contract'
import { answerWords, hasAfter, markNumber, ownMarks } from './marks.ts'
import { webAddress } from './shipped.ts'

// What a chat's Result tab and its marks say; pure, so every word and place has a test.

/** How far back a chat's results reach; with none in it there is no tab. */
export const RESULT_DAYS = 30

export const issueNumber = (line: Pick<ShippedLine, 'issue'>): string => line.issue.replace(/^issue_/, '')

/**
 * What stands beside a chat's talk, in one place for the tabs, the cards and the keys: a tab only where it holds
 * something, so a chat with nothing is the talk alone. The standing chat has only its notes. `lines` undefined: the
 * read is not there, and an address that asks for results keeps the tab. `covers`: Full size lies over the talk, so the
 * talk's keys rest.
 */
export function sideView(of: {
  standing: boolean
  lines: readonly ShippedLine[] | undefined
  /** the Issue the address names, else empty */
  asked: string
  /** the tab the address names */
  tab: TalkTab
  full: boolean
  wide: boolean
  /** a change was ordered or a plan is held; an open one among them */
  work: 'open' | 'done' | 'none'
  /** the chat has documents, or they could not be read, or the address names one */
  docs: boolean
  /** someone wrote into the notes */
  notes: boolean
}) {
  const lines = of.standing ? [] : (of.lines ?? [])
  const has = {
    work: !of.standing && of.work !== 'none',
    result: !of.standing && (lines.length > 0 || of.docs || (of.lines === undefined && of.tab === 'result')),
    // the address may ask for notes nobody has written yet, to write the first
    // Just talk has no tabs of its own: its notes stand only where the address names them
    notes: of.tab === 'notes' || (!of.standing && of.notes),
  }
  const tabs: readonly TalkTab[] = TALK_TABS.filter((one) => one === 'talk' || has[one])
  const shownTab: TalkTab = tabs.includes(of.tab) ? of.tab : 'talk'
  // beside the talk stands what matters: open work, then what came out, then what was done
  const first = (['work', 'result', 'notes'] as const).filter((one) => has[one])
  const preferred = of.work === 'open' ? first[0] : (first.find((one) => one !== 'work') ?? first[0])
  const side: SideTab | null = shownTab === 'talk' ? (preferred ?? null) : shownTab
  const line = lines.find((one) => issueNumber(one) === of.asked) ?? null
  const covers = of.full && line?.picture === true && (of.wide ? side : shownTab) === 'result'
  return { lines, line, shownTab, side, covers, tabs }
}

/** "Live on <where>, tried live" or "Tested, not tried live"; null: the ship says neither. */
export function triedWords({ live, tried }: Pick<ShippedLine, 'live' | 'tried'>): string | null {
  if (tried === 'tested') return 'Tested, not tried live'
  if (tried === 'live') return live === null ? 'Tried live' : `Live on ${live}, tried live`
  return live === null ? null : `Live on ${live}`
}

/** Where a mark stands: sent, with the agent, being fixed, answered. `message`: where its message to the chat stands. */
export function markStand(
  mark: Pick<MarkView, 'disposition' | 'lost' | 'issue'>,
  message: ThreadState | null | undefined,
): string {
  if (mark.disposition === 'applied') return 'Answered'
  // lost: nothing is on it any more, answered or not
  if (mark.disposition !== null || mark.lost) return answerWords(mark) ?? 'Answered'
  if (mark.issue !== null) return `Being fixed as Issue ${mark.issue}`
  return message === 'reading' || message === 'answered' ? 'With the agent' : 'Sent'
}

/** His marks in the order he sent them; the number of a mark is its place in this list. */
export const inSentOrder = (marks: readonly MarkView[]): MarkView[] =>
  ownMarks(marks).toSorted((a, b) => markNumber(a.id) - markNumber(b.id))

/** The open ones first, then the answered, each in the order sent. */
export const openFirst = <T extends { mark: Pick<MarkView, 'disposition'> }>(marks: readonly T[]): T[] =>
  marks.toSorted((a, b) => Number(a.mark.disposition !== null) - Number(b.mark.disposition !== null))

/** More marks than this in the talk are counted until he asks for them. */
export const MARKS_IN_TALK = 6

/** Whether something of these marks may still arrive: an answer, or a picture of one. */
export const stillArriving = (marks: readonly MarkView[]): boolean =>
  ownMarks(marks).some(
    (mark) =>
      !mark.lost &&
      (mark.disposition === null || mark.crops.before === null || (hasAfter(mark) && mark.crops.after === null)),
  )

const pathOf = (address: string): string | null => {
  try {
    const url = new URL(address)
    return `${url.origin}${url.pathname.replace(/\/$/, '')}`
  } catch {
    return null
  }
}

/** The marks of this chat on the page a result shows. */
export function marksOfResult(marks: readonly MarkView[], thread: number, look: string | null): MarkView[] {
  const address = webAddress(look)
  const page = address === null ? null : pathOf(address)
  if (page === null) return []
  return inSentOrder(marks.filter((mark) => mark.chat === thread && pathOf(mark.page.url) === page))
}

/**
 * Where on the picture a mark stands, as shares of its width and height; null where it cannot be said. The picture is
 * taken as wide as the window he marked in, so a tall one reaches further down the page.
 */
export function pinOf(
  { boundingBox, viewport }: Pick<MarkView, 'boundingBox' | 'viewport'>,
  picture: { width: number; height: number } | null,
): { x: number; y: number } | null {
  if (!boundingBox || !viewport || !picture || picture.width === 0 || picture.height === 0) return null
  const x = (boundingBox.x + boundingBox.width / 2) / viewport.width
  const y = (boundingBox.y + boundingBox.height / 2) / ((viewport.width * picture.height) / picture.width)
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null
}
