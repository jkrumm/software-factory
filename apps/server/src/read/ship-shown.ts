import { ShipShown } from '@software-factory/contract'

/** Whether a ship's picture is still on this host (`Pictures.has`). */
export type KeptPicture = (name: string) => Promise<boolean>

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null)

/** What the payload of a `shipped` event shows; with no `kept` handed in, no picture. */
export async function shipShown(payload: unknown, kept: KeptPicture | undefined): Promise<ShipShown> {
  const stated = typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>) : {}
  const name = text(stated.picture)
  return ShipShown.parse({
    look: text(stated.look),
    live: text(stated.live),
    tried: stated.tried === 'live' || stated.tried === 'tested' ? stated.tried : null,
    picture: name !== null && kept !== undefined && (await kept(name)),
  })
}
