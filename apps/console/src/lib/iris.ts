import { persisted } from 'basalt-ui'
import * as z from 'zod'

/** Whether Iris takes a recording for a chat (`iris://record`). Off until the Iris that answers it is on his iPhone. */
const IRIS_RECORDS = false

/** Per device, so it can be tried on one before it is the default. */
export const irisRecords = persisted('talk:iris', { version: 1, initial: IRIS_RECORDS, schema: z.boolean() })

/** Iris runs on Apple devices, and the bar with the microphone is the iPhone's. */
export const isIPhone = (userAgent: string): boolean => /\biPhone\b/.test(userAgent)

export const irisRecordUrl = (chat: number | null): string =>
  `iris://record?to=factory${chat === null ? '' : `&chat=${chat}`}`

/** The chat whose page is open, else null. `standing` is the number of the chat that is also at `/chats/talk`. */
export const chatOfPath = (pathname: string, standing: number | null = null): number | null => {
  // a room beside the chat, and a place under Machines, leave the chat open
  const chat = /^\/chats\/(talk|[1-9]\d*)(?:\/[a-z]+(?:\/[^/]+)?)?$/.exec(pathname)?.[1]
  if (chat === undefined) return null
  return chat === 'talk' ? standing : Number(chat)
}

/** Follows the address as a tapped link would, which is how an app's own scheme opens from a web page. */
export function handToIris(chat: number | null): void {
  const link = document.createElement('a')
  link.href = irisRecordUrl(chat)
  link.dataset.iris = ''
  document.body.append(link)
  link.click()
  link.remove()
}

/**
 * iOS raises the keyboard only for a focus made inside the tap itself, and the page with the field comes after it. A
 * field of no size takes the focus now, and the composer takes it over.
 */
export function holdKeyboard(): void {
  const held = document.createElement('input')
  held.setAttribute('aria-hidden', 'true')
  held.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px'
  document.body.append(held)
  held.focus({ preventScroll: true })
  held.addEventListener('blur', () => held.remove(), { once: true })
  setTimeout(() => held.remove(), 3000)
}
