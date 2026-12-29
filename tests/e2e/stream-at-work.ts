import type { AtWork } from '@software-factory/contract'
import type { Page } from '@playwright/test'

// The stream carries the agents at work of the real server (`?at-work=1`): a test that stands in for `/v1/at-work` takes
// that part of the stream over too, or the real agents would take the fixture's place.

const HELD = `
  const native = window.fetch
  window.fetch = async (input, init) => {
    const response = await native(input, init)
    if (!String(input).includes('/v1/stream') || !response.body) return response
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    const encoder = new TextEncoder()
    let rest = ''
    const body = new ReadableStream({
      start(controller) {
        window.__pushAtWork = (work) =>
          controller.enqueue(encoder.encode('event: at-work\\ndata: ' + JSON.stringify({ work }) + '\\n\\n'))
      },
      async pull(controller) {
        const { done, value } = await reader.read()
        if (done) return controller.close()
        const blocks = (rest + decoder.decode(value, { stream: true })).split('\\n\\n')
        rest = blocks.pop() ?? ''
        const kept = blocks.filter((block) => !block.startsWith('event: at-work'))
        controller.enqueue(encoder.encode(kept.map((block) => block + '\\n\\n').join('')))
      },
      cancel: (reason) => reader.cancel(reason),
    })
    return new Response(body, { status: response.status, headers: response.headers })
  }
`

/** Keeps the server's agents at work off the page's stream. Before the page loads. */
export async function holdStreamAtWork(page: Page): Promise<void> {
  await page.addInitScript(HELD)
}

/** Says on the page's stream what stands at work now, as the server does when a station moves. */
export async function pushAtWork(page: Page, work: AtWork): Promise<void> {
  await page.evaluate(
    (given) => (window as unknown as { __pushAtWork: (work: AtWork) => void }).__pushAtWork(given),
    work,
  )
}
