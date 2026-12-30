import { ROOMS } from './rooms.ts'
import { STATE_LABELS } from '@software-factory/contract'

type Room = (typeof ROOMS)[number]

/** The rooms as views, by id: their names, sentences and addresses stand once, in `rooms.ts`. */
const ROOM = Object.fromEntries(ROOMS.map(({ id, name, sentence, to }) => [id, { name, sentence, to }])) as {
  [R in Room as R['id']]: Pick<R, 'name' | 'sentence' | 'to'>
}

/**
 * The places that have views, each view an address and a tab of the tool row (`docs/design/clear.md` "The frame"). The first
 * view stands at the place's own address. Figures keeps its address and stands under Results until its
 * parts have moved. The rail, the tabs and Find read this list.
 */
export const PLACES = [
  {
    id: 'work',
    name: 'Work',
    views: [
      // `also`: the names of the lists it holds, so Find still knows them
      {
        name: 'List',
        sentence: ROOM.queue.sentence,
        to: ROOM.queue.to,
        also: [STATE_LABELS.queued, STATE_LABELS.atWork],
      },
      ROOM.flow,
      { name: 'Chain', sentence: 'Who waits on whom, as a drawing', to: '/work/chain' },
      { name: 'Ended', sentence: 'The agents whose change is closed, the last 24 hours', to: '/work/ended' },
    ],
  },
  {
    id: 'results',
    name: 'Results',
    views: [ROOM.impact, ROOM.delivery, { name: 'Figures', sentence: 'The machines and the team', to: '/factory' }],
  },
  { id: 'limits', name: 'Limits', views: [{ ...ROOM.machines, also: ['Bottleneck'] }, ROOM.subscriptions] },
  {
    id: 'documents',
    name: 'Documents',
    views: [
      {
        name: 'Documents',
        sentence: 'What was written for you, by its plan',
        to: '/documents',
        also: ['Library', 'Reading'],
      },
    ],
  },
] as const satisfies ReadonlyArray<{
  id: string
  name: string
  views: ReadonlyArray<{ name: string; sentence: string; to: string; also?: readonly string[] }>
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
