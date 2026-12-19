import { Agentation } from 'agentation'
import { createRoot } from 'react-dom/client'
import { ANSWERS_POLL_MS, HEALTH_POLL_MS, cleanStorage, mountPanel, readAnswers } from './panel.ts'

/** The script that serves this bundle names the factory project: `<script src="/marks/toolbar.js" data-repo="<project>">`. */
const script = document.currentScript
const repo = script instanceof HTMLScriptElement ? script.dataset.repo : undefined

const IDENTIFYING = ['data-src-file', 'data-src-loc', 'data-testid']

/** Send: the toolbar's output and its marks, with the page's viewport and browser, to the factory (plan marks D7). */
function sender(endpoint: string): (output: string, annotations: unknown[]) => void {
  return (output, annotations) => {
    fetch(`${endpoint}/submit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        url: location.href,
        output,
        annotations,
        viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
        userAgent: navigator.userAgent,
      }),
    }).catch((error: unknown) => console.warn('[marks] send failed', error))
  }
}

async function start(project: string): Promise<void> {
  const endpoint = `/marks/r/${project}`
  const pathname = location.pathname
  // A closed mark is gone from the toolbar before it reads its storage.
  const answers = await readAnswers({ endpoint, pathname })
  if (answers) cleanStorage({ storage: localStorage, pathname, closed: new Set(answers.map((answer) => answer.id)) })

  const host = document.createElement('div')
  host.id = 'agentation-toolbar-root'
  document.body.append(host)
  createRoot(host).render(
    <Agentation endpoint={endpoint} identifyingAttributes={IDENTIFYING} onSubmit={sender(endpoint)} />,
  )

  const panel = mountPanel({ endpoint, pathname })
  const whileVisible = (run: () => Promise<void>) => () => {
    if (document.visibilityState === 'visible') void run()
  }
  const refresh = whileVisible(() => panel.refresh())
  const check = whileVisible(() => panel.check())
  void panel.refresh()
  void panel.check()
  setInterval(refresh, ANSWERS_POLL_MS)
  setInterval(check, HEALTH_POLL_MS)
  document.addEventListener('visibilitychange', () => {
    refresh()
    check()
  })
  addEventListener('focus', refresh)
}

function mount(): void {
  if (!repo) {
    console.error('[marks] the toolbar script has no data-repo: it is not mounted')
    return
  }
  void start(repo)
}

if (document.body) mount()
else document.addEventListener('DOMContentLoaded', mount, { once: true })
