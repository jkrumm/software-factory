import { createHmac } from 'node:crypto'

/**
 * A member's API token: the hex of HMAC-SHA256 keyed by the owner's token over `member:<name>`. It is derived, never
 * stored, so no secret is provisioned for a member, and rotating FACTORY_TOKEN rotates every member's token with it.
 */
export const memberToken = (ownerToken: string, name: string): string =>
  createHmac('sha256', ownerToken).update(`member:${name}`).digest('hex')
