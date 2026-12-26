/**
 * The rooms of the factory, in the order of the top edge (`DESIGN.md` "The Overview and its rooms"): the one place of their
 * names. `sentence` stands under the room's title and is its tooltip. A room joins with the row that builds it, and
 * `tests/e2e/old.e2e.ts` walks this list: a room is tested for old, failed and missing readings from its first day.
 */
export const ROOMS = [
  { id: 'overview', name: 'Overview', sentence: 'What came out, what is at work, what is next', to: '/' },
  {
    id: 'subscriptions',
    name: 'Subscriptions',
    sentence: 'Whether the accounts last, and what would expire',
    to: '/subscriptions',
  },
  { id: 'queue', name: 'Queued', sentence: 'What stands in line, and why the rest cannot start yet', to: '/queue' },
] as const satisfies ReadonlyArray<{ id: string; name: string; sentence: string; to: string }>

export type Room = (typeof ROOMS)[number]
