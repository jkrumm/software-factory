/** What the page shows besides the toolbar (plan marks D14): the pill of answered marks, the list behind it and the red line. */

/** A closed mark as `GET answers` sends it (`MarkAnswers` of the contract; this package imports nothing of the factory). */
export interface Answer {
  id: string
  comment: string
  disposition: 'applied' | 'deferred' | 'declined' | null
  note: string | null
  issue: number | null
  closedAt: string
}

/** The panel reads the answers on this beat while the tab is visible, and the bundle asks `health` on its own. */
export const ANSWERS_POLL_MS = 30_000
export const HEALTH_POLL_MS = 10_000

export const OFFLINE_LINE = 'Not connected to the factory: marks stay on this page'

/** The zinc pair of the toolbar's dark face, and the red of the offline line. */
const COLORS = { ground: '#1f1f23', text: '#f2f2f5', red: '#ef4444' } as const

/** His mark's fate in his words: a deferred or an unanswered mark waits for the next sitting. */
export function verdictWord(disposition: Answer['disposition']): string {
  if (disposition === 'applied') return 'applied'
  if (disposition === 'declined') return 'declined'
  return 'kept for the next sitting'
}

/** The pill's label: the invitation while nothing is answered, then the count. */
export const pillText = (count: number): string =>
  count === 0 ? 'Mark this page' : `Mark this page · ${count} answered`

/** The first line of the panel: what the pill's click leads to, before any answer. */
export const HELP_LINE = 'Click the dark button bottom right, click what is wrong, write it, press Send.'

/** One line of the list: what he wrote, what became of it, what is true now, and the Issue. */
export interface AnswerLine {
  words: string
  verdict: string
  now: string | null
  issue: string | null
}

export function answerLine(answer: Answer): AnswerLine {
  const now = answer.note?.trim()
  return {
    words: answer.comment,
    verdict: verdictWord(answer.disposition),
    now: now ? now : null,
    issue: answer.issue === null ? null : `Issue ${answer.issue}`,
  }
}

/** What the panel lists: the help line first, then one line per answer. */
export function panelContent(answers: Answer[]): { help: string; lines: AnswerLine[] } {
  return { help: HELP_LINE, lines: answers.map(answerLine) }
}

/** The part of `Storage` the cleaner uses. */
export type MarkStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** The key the toolbar keeps a page's marks under (agentation's STORAGE_PREFIX; storage is per origin, the key per pathname). */
export const storageKey = (pathname: string): string => `feedback-annotations-${pathname}`

/**
 * Removes every entry of the page's stored marks whose id is one of `closed`, so a closed marker never returns after a
 * reload. Returns how many it removed; storage that is not a list, or not JSON, is left as it is.
 */
export function cleanStorage(input: { storage: MarkStorage; pathname: string; closed: ReadonlySet<string> }): number {
  const { storage, pathname, closed } = input
  const key = storageKey(pathname)
  try {
    const raw = storage.getItem(key)
    if (!raw) return 0
    const stored: unknown = JSON.parse(raw)
    if (!Array.isArray(stored)) return 0
    const kept = stored.filter((entry) => !(isRecord(entry) && typeof entry.id === 'string' && closed.has(entry.id)))
    const removed = stored.length - kept.length
    if (removed === 0) return 0
    if (kept.length === 0) storage.removeItem(key)
    else storage.setItem(key, JSON.stringify(kept))
    return removed
  } catch {
    return 0
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/** `GET answers`, or an empty list when the factory does not answer. */
export async function readAnswers(input: {
  endpoint: string
  pathname: string
  fetcher?: typeof fetch
}): Promise<Answer[] | null> {
  const { endpoint, pathname, fetcher = fetch } = input
  try {
    const response = await fetcher(`${endpoint}/answers?path=${encodeURIComponent(pathname)}`, {
      signal: AbortSignal.timeout(5_000),
    })
    if (!response.ok) return null
    const body: unknown = await response.json()
    if (!isRecord(body) || !Array.isArray(body.answers)) return null
    return body.answers.filter(isAnswer)
  } catch {
    return null
  }
}

function isAnswer(value: unknown): value is Answer {
  return isRecord(value) && typeof value.id === 'string' && typeof value.comment === 'string'
}

/** `GET health`: true while the factory answers. */
export async function isConnected(input: { endpoint: string; fetcher?: typeof fetch }): Promise<boolean> {
  const { endpoint, fetcher = fetch } = input
  try {
    const response = await fetcher(`${endpoint}/health`, { signal: AbortSignal.timeout(3_000) })
    return response.ok
  } catch {
    return false
  }
}

const STYLE = `
:host { all: initial }
.box { position: fixed; left: 12px; bottom: 12px; z-index: 2147483000; display: flex; flex-direction: column;
  align-items: flex-start; gap: 6px; font: 12px/1.4 system-ui, sans-serif; color: ${COLORS.text} }
.pill, .offline, .list { border-radius: 8px; box-shadow: 0 2px 8px #0006 }
.pill { padding: 4px 10px; cursor: pointer; font: inherit; background: ${COLORS.text}; color: ${COLORS.ground}; border: 1px solid #00000022 }
.offline, .list { background: ${COLORS.ground}; color: ${COLORS.text}; border: 1px solid #ffffff22 }
.offline { padding: 4px 10px; border-color: ${COLORS.red}; color: ${COLORS.red} }
.list { max-width: 360px; max-height: 50vh; overflow: auto; padding: 4px 0 }
.help { padding: 8px 12px; opacity: 0.75 }
.answers { margin: 0; padding: 0; list-style: none }
.answers li { padding: 8px 12px; border-top: 1px solid #ffffff14 }
.answers li:first-child { border-top: 0 }
.verdict { font-weight: 600 }
.now, .issue { opacity: 0.75 }
[hidden] { display: none !important }
`

export interface Panel {
  /** one read of the answers, now */
  refresh(): Promise<void>
  /** one ask of `health`, now */
  check(): Promise<void>
}

/** Our own element: one host with an open shadow root of its own, apart from the toolbar's, bottom left. */
export function mountPanel(input: { endpoint: string; pathname: string; document?: Document }): Panel {
  const { endpoint, pathname, document: doc = document } = input
  const host = doc.createElement('div')
  host.id = 'factory-marks-panel'
  // the toolbar's own mark for its parts: in feedback mode a click on the panel is a click, not a mark on the page
  host.setAttribute('data-feedback-toolbar', '')
  const root = host.attachShadow({ mode: 'open' })
  const style = doc.createElement('style')
  style.textContent = STYLE
  const box = doc.createElement('div')
  box.className = 'box'
  const offline = doc.createElement('div')
  offline.className = 'offline'
  offline.textContent = OFFLINE_LINE
  offline.hidden = true
  const list = doc.createElement('div')
  list.className = 'list'
  list.hidden = true
  const help = doc.createElement('div')
  help.className = 'help'
  const answerList = doc.createElement('ul')
  answerList.className = 'answers'
  list.append(help, answerList)
  const pill = doc.createElement('button')
  pill.type = 'button'
  pill.className = 'pill'
  pill.addEventListener('click', () => {
    list.hidden = !list.hidden
  })
  box.append(list, pill, offline)
  root.append(style, box)
  doc.body.append(host)

  // the pill is always there while the panel is mounted: it invites a first mark and counts the answers after
  const show = (answers: Answer[]): void => {
    const content = panelContent(answers)
    pill.textContent = pillText(answers.length)
    help.textContent = content.help
    answerList.replaceChildren(...content.lines.map((line) => item(doc, line)))
  }
  show([])

  return {
    async refresh() {
      const answers = await readAnswers({ endpoint, pathname })
      if (answers) show(answers)
    },
    async check() {
      offline.hidden = await isConnected({ endpoint })
    },
  }
}

function item(doc: Document, line: AnswerLine): HTMLLIElement {
  const li = doc.createElement('li')
  const parts: [string, string][] = [
    ['words', line.words],
    ['verdict', line.verdict],
  ]
  if (line.now) parts.push(['now', line.now])
  if (line.issue) parts.push(['issue', line.issue])
  li.append(
    ...parts.map(([className, text]) => {
      const div = doc.createElement('div')
      div.className = className
      div.textContent = text
      return div
    }),
  )
  return li
}
