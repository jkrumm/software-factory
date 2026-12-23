/** What the page shows besides the toolbar (plan marks D14): the label beside its button, the list of answered marks and the red line. */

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

/** The label beside the toolbar's button, and the second part that counts the answers (null while there are none). */
export const LABEL = 'Mark this page'
export const answeredText = (count: number): string | null => (count === 0 ? null : `${count} answered`)

/** The toolbar's own documented shortcut: upstream has no call that opens it. */
export const OPEN_SHORTCUT = { key: 'f', metaKey: true, shiftKey: true, bubbles: true } as const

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

/** Astro's own dev toolbar is hidden on the page, not turned off: the marks read `data-astro-source-file`, which Astro writes only while it is on. */
const PAGE_STYLE = 'astro-dev-toolbar { display: none !important }'

/** The toolbar's closed button is 44px, 1.25rem off the right and bottom edges; the label stands on the same line. */
const STYLE = `
:host { all: initial }
.box { position: fixed; right: 1.25rem; bottom: 1.25rem; z-index: 2147483000; display: flex; flex-direction: column;
  align-items: flex-end; gap: 6px; pointer-events: none; font: 12px/1.4 system-ui, sans-serif; color: ${COLORS.text} }
.box > * { pointer-events: auto }
.label, .offline, .list { box-shadow: 0 2px 8px #0006 }
.label { display: flex; height: 44px; margin-right: 52px; border-radius: 22px; overflow: hidden;
  background: ${COLORS.text}; color: ${COLORS.ground}; border: 1px solid #00000022; box-sizing: border-box }
.label button { padding: 0 14px; cursor: pointer; font: inherit; color: inherit; background: none; border: 0 }
.label button + button { border-left: 1px solid #00000022 }
.open .label { visibility: hidden }
.offline, .list { border-radius: 8px; background: ${COLORS.ground}; color: ${COLORS.text}; border: 1px solid #ffffff22 }
.offline { padding: 4px 10px; border-color: ${COLORS.red}; color: ${COLORS.red} }
.list { max-width: 360px; max-height: 50vh; overflow: auto; padding: 4px 0 }
.answers { margin: 0; padding: 0; list-style: none }
.answers li { padding: 8px 12px; border-top: 1px solid #ffffff14 }
.answers li:first-child { border-top: 0 }
.verdict { font-weight: 600 }
.now, .issue { opacity: 0.75 }
[hidden] { display: none !important }
`

/**
 * Calls `onChange` with whether the toolbar is open, on every change. The toolbar renders into a shadow root of its own
 * after it mounts, and says it is closed by hiding its group of controls.
 */
function watchToolbar(doc: Document, onChange: (open: boolean) => void): void {
  const watch = (): boolean => {
    const root = doc.querySelector('agentation-toolbar')?.shadowRoot
    if (!root) return false
    const read = () => onChange(root.querySelector('[aria-label="Feedback controls"][aria-hidden="false"]') !== null)
    new MutationObserver(read).observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['aria-hidden'],
    })
    read()
    return true
  }
  if (watch()) return
  const waiting = new MutationObserver(() => {
    if (watch()) waiting.disconnect()
  })
  waiting.observe(doc.body, { subtree: true, childList: true })
}

export interface Panel {
  /** one read of the answers, now */
  refresh(): Promise<void>
  /** one ask of `health`, now */
  check(): Promise<void>
}

/** Our own element: one host with an open shadow root of its own, apart from the toolbar's, bottom right beside it. */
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
  const answerList = doc.createElement('ul')
  answerList.className = 'answers'
  list.append(answerList)
  const label = doc.createElement('div')
  label.className = 'label'
  const invite = doc.createElement('button')
  invite.type = 'button'
  invite.textContent = LABEL
  invite.addEventListener('click', () => {
    doc.body.dispatchEvent(new KeyboardEvent('keydown', OPEN_SHORTCUT))
  })
  const answered = doc.createElement('button')
  answered.type = 'button'
  answered.addEventListener('click', () => {
    list.hidden = !list.hidden
  })
  label.append(invite, answered)
  box.append(list, offline, label)
  root.append(style, box)
  const pageStyle = doc.createElement('style')
  pageStyle.textContent = PAGE_STYLE
  doc.head.append(pageStyle)
  doc.body.append(host)
  watchToolbar(doc, (open) => {
    box.classList.toggle('open', open)
    if (open) list.hidden = true
  })

  // the label is always there while the panel is mounted: it invites a first mark and counts the answers after
  const show = (answers: Answer[]): void => {
    const text = answeredText(answers.length)
    answered.textContent = text
    answered.hidden = text === null
    if (text === null) list.hidden = true
    answerList.replaceChildren(...answers.map((answer) => item(doc, answerLine(answer))))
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
