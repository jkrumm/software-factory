import { createHmac } from 'node:crypto'

/**
 * The API token of the agent behind a chat: `<number>.<hex>`, the hex of HMAC-SHA256 keyed by the owner's token over
 * `thread:<number>`. Derived like a member's (`member-token.ts`): no secret is provisioned, and rotating FACTORY_TOKEN
 * rotates it. Chats come at any time, so none is listed: the token says its own number.
 */
export const threadToken = (ownerToken: string, thread: number): string =>
  `${thread}.${createHmac('sha256', ownerToken).update(`thread:${thread}`).digest('hex')}`

/** The chat a token names before its dot, or null when it has not that shape. The token is still to be compared. */
export const threadNumberOf = (token: string): number | null => {
  const number = Number(/^([1-9][0-9]{0,9})\./.exec(token)?.[1])
  return Number.isSafeInteger(number) ? number : null
}
