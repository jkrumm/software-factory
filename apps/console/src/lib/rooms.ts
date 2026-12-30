import { linkOptions } from '@tanstack/react-router'

/**
 * The rooms of the factory, in the order of the top edge (`DESIGN.md` "The Overview and its rooms"): the one place of their
 * names. `sentence` says what it answers (Find reads it). A room joins with the row that builds it, and
 * `tests/e2e/old.e2e.ts` walks this list: a room is tested for old, failed and missing readings from its first day.
 */
export const ROOMS = [
  { id: 'overview', name: 'Overview', sentence: 'What came out, what is at work, what is next', to: '/' },
  {
    id: 'machines',
    name: 'Machines',
    sentence: 'What holds the factory back, its cure, and how loaded each machine is',
    to: '/limits',
  },
  {
    id: 'subscriptions',
    name: 'Subscriptions',
    sentence: 'Whether the accounts last, and what would expire',
    to: '/limits/subscriptions',
  },
  {
    id: 'queue',
    name: 'Work',
    sentence: 'Every open change by its station, what is queued and why it cannot start yet',
    to: '/work',
  },
  {
    id: 'flow',
    name: 'Flow',
    sentence: 'How work comes in and moves through the factory, and which standing agent acts where',
    to: '/work/flow',
  },
  {
    id: 'delivery',
    name: 'How fast',
    sentence: 'How long a change takes until it is live, and what takes longest',
    to: '/results/fast',
  },
  {
    id: 'impact',
    name: 'What came out',
    sentence: 'What came out, who can see it and what is worth an act',
    to: '/results',
  },
] as const satisfies ReadonlyArray<{ id: string; name: string; sentence: string; to: string }>

export type Room = (typeof ROOMS)[number]

/**
 * Where a square of the belt and a row of the list lead: the agent's own page, and for a change no lead has started the
 * panel of its Issue (a plain click on an Issue link opens the peek, `components/peek/host.tsx`).
 */
export const agentHref = ({ agent, number }: { agent: string | null; number: number }) =>
  agent
    ? linkOptions({ to: '/agents/$id', params: { id: agent } })
    : linkOptions({ to: '/issues/$id', params: { id: String(number) } })
