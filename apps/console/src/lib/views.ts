import { ROOMS } from './rooms.ts'
import { STATE_LABELS } from '@software-factory/contract'

type Room = (typeof ROOMS)[number]

/** The rooms as views, by id: their names, sentences and addresses stand once, in `rooms.ts`. */
const ROOM = Object.fromEntries(ROOMS.map(({ id, name, sentence, to }) => [id, { name, sentence, to }])) as {
  [R in Room as R['id']]: Pick<R, 'name' | 'sentence' | 'to'>
}

/**
 * The places that have views, each view an address and a tab of the tool row (`docs/design/clear.md` "The frame"). The first
 * view stands at the place's own address. Pulse and Figures keep their addresses and stand under Results until their
 * parts have moved. The rail, the tabs and Find read this list.
 */
export const PLACES = [
  {
    id: 'work',
    name: 'Work',
    views: [
      { name: 'List', sentence: 'Every open change, what cannot start yet and who waits on whom', to: '/work' },
      ROOM.queue,
      {
        name: STATE_LABELS.atWork,
        sentence: 'Every agent at work, the longest at its station first',
        to: '/work/at-work',
      },
      ROOM.flow,
    ],
  },
  {
    id: 'results',
    name: 'Results',
    views: [
      { name: 'Shipped', sentence: 'What came out, and who can see it', to: '/results' },
      { name: 'Look at', sentence: 'What is new to look at, and what you looked at', to: '/results/look' },
      ROOM.delivery,
      ROOM.impact,
      { name: 'Changes', sentence: 'What was changed on the machine, and whether it worked', to: '/results/changes' },
      { name: 'Pulse', sentence: 'What happened, how long the work lasts, the plans', to: '/pulse' },
      { name: 'Figures', sentence: 'Targets, friction, projects and what the agents brought', to: '/factory' },
    ],
  },
  { id: 'limits', name: 'Limits', views: [ROOM.bottleneck, ROOM.machines, ROOM.subscriptions] },
  {
    id: 'documents',
    name: 'Documents',
    views: [
      { name: 'Library', sentence: 'What was written for you, by its plan', to: '/documents' },
      { name: 'Reading', sentence: 'Every document and collection in one table', to: '/documents/reading' },
    ],
  },
] as const satisfies ReadonlyArray<{
  id: string
  name: string
  views: ReadonlyArray<{ name: string; sentence: string; to: string }>
}>

export type Place = (typeof PLACES)[number]
export type ViewTarget = Place['views'][number]['to']

/** What the header calls a view: the first one bears the name of its place. */
export const viewTitle = (to: string, name: string): string =>
  PLACES.find((place) => place.views[0].to === to)?.name ?? name

const under = (pathname: string, base: string): boolean => pathname === base || pathname.startsWith(`${base}/`)

/** The place a page stands in, by its views and the pages under them; a document is one of Documents at its own address. */
export function placeAt(pathname: string): Place | null {
  const path = under(pathname, '/artifacts') ? '/documents' : pathname
  return PLACES.find((place) => place.views.some((view) => under(path, view.to))) ?? null
}
