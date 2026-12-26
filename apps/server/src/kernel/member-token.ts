import { createHmac } from 'node:crypto'

/**
 * A member's API token: the hex of HMAC-SHA256 keyed by the owner's token over `member:<name>`. It is derived, never
 * stored, so no secret is provisioned for a member, and rotating FACTORY_TOKEN rotates every member's token with it.
 */
export const memberToken = (ownerToken: string, name: string): string =>
  createHmac('sha256', ownerToken).update(`member:${name}`).digest('hex')

/**
 * A lead's API token: `<key>.<hex>`, the key being its terminal's (`lead-<issue>-<attempt>`) and the hex HMAC-SHA256
 * keyed by the owner's token over `lead:<key>`. Derived like a member's; the token says whose it is, so none is listed.
 */
export const leadToken = (ownerToken: string, key: string): string =>
  `${key}.${createHmac('sha256', ownerToken).update(`lead:${key}`).digest('hex')}`

/** The key a token names before its last dot, or null when it has no dot. The token is still to be compared. */
export const leadTokenKey = (token: string): string | null => {
  const dot = token.lastIndexOf('.')
  return dot < 0 ? null : token.slice(0, dot)
}
