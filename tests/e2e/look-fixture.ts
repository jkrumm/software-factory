import type { Page } from '@playwright/test'
import type { LookAtEntry, LookAtModel } from '@software-factory/contract'
import { suiteNow } from './fixtures.ts'
import { pictureFixture } from './shipped-fixture.ts'
import type { ShotAnswer } from './shot-answers.ts'

// "Look at" as `GET /v1/look-at` answers it. The seeded world keeps no pictures, so the entries are served here; an entry
// he opens (`POST /v1/looked`) is listed under `seen` from then on, as the server does it.

const ago = (hours: number): string => new Date(suiteNow() - hours * 3_600_000).toISOString()

const entry = (over: Partial<LookAtEntry> & Pick<LookAtEntry, 'id' | 'kind' | 'title'>): LookAtEntry => ({
  product: 'argo',
  plan: null,
  short: over.title,
  line: '',
  picture: null,
  at: ago(2),
  address: `/issues/${over.id.replace('issue_', '')}`,
  look: null,
  minutes: null,
  ...over,
})

export const lookEntries = (): LookAtEntry[] => [
  entry({
    id: 'issue_9001',
    kind: 'result',
    title: 'Mail',
    short: 'Mail',
    line: 'You can now archive a thread with one swipe and take it back from the line under the list',
    picture: '/v1/issues/9001/picture',
    look: 'https://example.com/mail',
  }),
  entry({
    id: 'argo/desk',
    kind: 'plan',
    title: 'Desk',
    short: 'Desk',
    line: 'What needs you takes minutes and ends by itself.',
    address: '/products/argo/plans/desk',
  }),
  entry({
    id: 'artifact_1',
    kind: 'document',
    title: 'The factory you talk to',
    short: 'The factory you talk to',
    line: 'One page you write to, and it answers.',
    address: '/artifacts/artifact_1',
    minutes: 4,
  }),
]

/** More than five, for the design round (`make shot`): results first, a plan, two documents and a row with no picture. */
export const shotLookEntries = (): LookAtEntry[] => [
  ...lookEntries().slice(0, 1),
  entry({
    id: 'issue_9002',
    kind: 'result',
    title: 'The export page shows what failed, why it failed and offers to try it again',
    short: 'The export page shows what failed, why it failed and offers to try it again',
    picture: '/v1/issues/9002/picture',
    look: 'https://example.com/export',
  }),
  entry({
    id: 'issue_9004',
    kind: 'result',
    title: 'Draw',
    short: 'Draw',
    line: 'Unsaved edits survive reopening',
    picture: '/v1/issues/9004/picture',
    look: 'https://example.com/draw',
  }),
  ...lookEntries().slice(1, 2),
  entry({
    id: 'issue_9003',
    kind: 'answer',
    title: 'Planning Poker',
    short: 'Planning Poker',
    line: 'Your mark is fixed',
  }),
  ...lookEntries().slice(2),
  entry({
    id: 'artifact_2',
    kind: 'document',
    title: 'Plan: queue storage',
    short: 'Plan: queue storage',
    line: 'Where the queue lives, what it costs and what we give up with each of the two ways.',
    address: '/artifacts/artifact_2',
    minutes: 7,
  }),
]

export const shotLookedEntries = (): LookAtEntry[] => [
  entry({ id: 'issue_9005', kind: 'result', title: 'Iris', short: 'Iris', line: 'A reply is read aloud', at: ago(20) }),
  entry({
    id: 'artifact_3',
    kind: 'document',
    title: 'Study: mail retries',
    short: 'Study: mail retries',
    address: '/artifacts/artifact_3',
    minutes: 5,
    at: ago(30),
  }),
]

export async function serveLookAt(
  page: Page,
  { entries = lookEntries(), gone = [] }: { entries?: LookAtEntry[]; gone?: string[] } = {},
): Promise<void> {
  const looked = new Set<string>()
  await page.route('**/v1/look-at*', (route) => {
    const search = new URL(route.request().url()).searchParams
    const seen = search.get('seen') === 'true'
    const listed = entries.filter((one) => looked.has(one.id) === seen)
    const shown = seen || search.get('all') === 'true' ? listed : listed.slice(0, 5)
    const model: LookAtModel = {
      at: new Date(suiteNow()).toISOString(),
      entries: shown,
      more: listed.length - shown.length,
      minutes: listed.reduce((sum, one) => sum + (one.minutes ?? 0), 0),
    }
    return route.fulfill({ json: model })
  })
  await page.route('**/v1/looked', (route) => {
    const { subject } = route.request().postDataJSON() as { subject: string }
    looked.add(subject)
    return route.fulfill({ json: { subject, at: new Date(suiteNow()).toISOString() } })
  })
  await page.route('**/v1/issues/*/picture', (route) => {
    const number = new URL(route.request().url()).pathname.split('/').at(-2) ?? ''
    return gone.includes(`issue_${number}`)
      ? route.fulfill({ status: 404, json: { error: 'no picture', code: 'not_found' } })
      : route.fulfill({ contentType: 'image/svg+xml', body: pictureFixture(Number(number)) })
  })
}

/** `GET /v1/look-at` for the shots: what is new, or what he has looked at with `seen=true`. */
export const shotAnswers: ShotAnswer[] = [
  {
    path: '/v1/look-at',
    answer: ({ url }) => {
      const seen = url.searchParams.get('seen') === 'true'
      // what he has looked at is no part of what is new
      const listed = seen ? shotLookedEntries() : shotLookEntries()
      const entries = seen || url.searchParams.get('all') === 'true' ? listed : listed.slice(0, 5)
      const minutes = listed.reduce((sum, one) => sum + (one.minutes ?? 0), 0)
      return Response.json({ at: new Date().toISOString(), entries, more: listed.length - entries.length, minutes })
    },
  },
]
