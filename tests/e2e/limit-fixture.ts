import type { Page } from '@playwright/test'
import {
  BottleneckModel,
  type LimitCure,
  type LimitKind,
  LimitNowReply,
  limitNowWords,
} from '@software-factory/contract'
import { limitFixture } from './now-fixture.ts'
import type { ShotAnswer } from './shot-answers.ts'

// The room behind the limit as `GET /v1/bottleneck` answers it, one fixture per kind: the seeded world has no stored look.

const HOUR = 3_600_000
const iso = (ms: number): string => new Date(ms).toISOString()

export const cureFixture = (patch: Partial<LimitCure> = {}, now = Date.now()): LimitCure => ({
  issue: 'issue_301',
  title: 'The next batch starts its checks while the one ahead still runs',
  short: 'The next batch starts its checks while the one ahead still runs',
  state: 'next',
  since: iso(now - HOUR),
  auto: true,
  undone: false,
  ...patch,
})

const USES: Record<string, BottleneckModel['uses']> = {
  processor: {
    form: 'classes',
    unit: 'cores',
    total: 9.6,
    rows: [
      { name: 'Checks and builds', value: 5.2 },
      { name: 'Agents', value: 3.1 },
      { name: 'macOS', value: 1.3 },
    ],
  },
  memory: {
    form: 'classes',
    unit: 'GB',
    total: 41.5,
    rows: [
      { name: 'Agents', value: 27 },
      { name: 'Products that run there', value: 14.5 },
    ],
  },
  merge: { form: 'merge', checkMinutes: 8, merges: 133, waitMinutes: 11 },
  places: { form: 'places', places: 2, ruled: 2, by: 'your project file', override: null, waiting: 22, max: 64 },
  ci: { form: 'ci', peak: 39, cap: 40, minutesAtCap: 22 },
  accounts: { form: 'accounts' },
  ramp: { form: 'parts', rows: [{ words: 'Issues waiting for room', value: 111, unit: 'Issues' }] },
}

const line = (words: string, value: number, unit: string) => ({ words, value, unit })
const LOOKS = [line('looks of the last 30 minutes that found it', 5, 'looks'), line('looks taken', 6, 'looks')]
const waiting = (n: number) => line('Issues waiting for room', n, 'Issues')

/** The proof and the repair of each kind, as the record would word them. */
const PROOF: Partial<Record<LimitKind, BottleneckModel['proof']>> = {
  merge: [line('lands in line', 7, 'lands'), line('the oldest has waited', 41, 'min')],
  places: [line('places', 2, 'places'), ...LOOKS, waiting(22)],
  processor: [...LOOKS, waiting(174)],
  memory: [...LOOKS, waiting(96)],
  ci: [line('minutes of the hour that found it', 22, 'min')],
  accounts: [...LOOKS, waiting(61)],
  ramp: [...LOOKS, waiting(111)],
}
const CURES: Partial<Record<LimitKind, string>> = {
  places: 'A third place opens while two changes wait in line',
  processor: 'Checks run on the MacBook when the mini has no free core',
  memory: 'An agent that waits gives back its memory',
}

/** Every limit with its figure of the hour: the server answers all of them but the one that holds. */
const REST: BottleneckModel['rest'] = [
  { kind: 'memory', words: "the mini's memory", figure: 'held nothing' },
  { kind: 'accounts', words: 'the accounts', figure: 'held nothing' },
  { kind: 'places', words: 'the places', figure: 'held 3 Issues in line' },
  { kind: 'merge', words: 'a merge line', figure: 'never full' },
  { kind: 'ci', words: 'the CI runners', figure: 'never at its 40 jobs' },
  { kind: 'processor', words: "the mini's processor", figure: 'held less than 1 Issue in line' },
  { kind: 'ramp', words: 'the pace of starts', figure: 'held nothing' },
]

export function bottleneckFixture(
  kind: LimitKind,
  patch: Partial<BottleneckModel> = {},
  now = Date.now(),
): BottleneckModel {
  const project = kind === 'merge' || kind === 'places' ? 'argo' : null
  const known = kind !== 'unknown'
  return BottleneckModel.parse({
    at: iso(now),
    hour: null,
    kind,
    words: limitNowWords(kind, { product: project && 'Argo' }),
    project,
    product: project && 'Argo',
    since: known ? iso(now - 3 * HOUR) : null,
    proof: PROOF[kind] ?? [],
    corrected: null,
    mini: {
      total: 9.6,
      rows: [
        { name: 'Checks and builds', value: 5.2 },
        { name: 'Agents', value: 3.1 },
        { name: 'macOS', value: 1.3 },
      ],
    },
    uses: USES[kind] ?? null,
    rest: known ? REST.filter((other) => other.kind !== kind) : [],
    held: {
      hours: Array.from({ length: 72 }, (_, i) => ({
        hour: iso(Math.floor(now / HOUR) * HOUR - (72 - i) * HOUR),
        kind: i % 9 === 0 ? 'merge' : i % 2 ? 'processor' : 'memory',
      })),
      totals: [
        { kind: 'processor', words: "the mini's processor", hours: 36 },
        { kind: 'memory', words: "the mini's memory", hours: 28 },
        { kind: 'merge', words: 'a merge line', hours: 8 },
      ],
    },
    tried: known
      ? [
          {
            at: iso(now - 40 * HOUR),
            what: 'One CI run for the changes behind a waiting release',
            figure: 'time a change holds the line',
            before: '16.9 min',
            after: '9.7 min',
            verdict: 'worked',
            issue: 'issue_290',
          },
        ]
      : [],
    cure: known ? cureFixture(CURES[kind] ? { title: CURES[kind] } : {}, now) : null,
    others:
      kind === 'merge'
        ? [
            {
              issue: 'issue_302',
              title: 'No second CI run after a rebase that shares no file',
              short: 'No second CI run after a rebase that shares no file',
              state: 'waiting',
            },
            {
              issue: 'issue_303',
              title: 'A shorter check before the merge window',
              short: 'A shorter check before the merge window',
              state: 'building',
            },
          ]
        : [],
    lend:
      kind === 'places'
        ? {
            project: 'argo',
            product: 'Argo',
            on: false,
            since: null,
            by: null,
            ask: true,
            brought: { stretches: 0, hours: 0 },
            missed: { at: iso(now - 40 * HOUR), waiting: 22 },
            elsewhere: [{ product: 'Shutterflow', since: iso(now - 30 * HOUR), stretches: 3, hours: 5 }],
          }
        : null,
    ...patch,
  })
}

export const limitReply = (cure: LimitNowReply['cure'], now = Date.now()): LimitNowReply =>
  LimitNowReply.parse({ at: iso(now), limit: limitFixture(now), cure, others: [] })

/** Answers `/v1/bottleneck` and `/v1/limit`. */
export async function serveLimit(
  page: Page,
  room: () => BottleneckModel,
  line: () => LimitNowReply = () => limitReply(cureFixture()),
): Promise<void> {
  await page.route('**/v1/bottleneck*', (route) => route.fulfill({ json: room() }))
  await page.route('**/v1/limit', (route) => route.fulfill({ json: line() }))
}

/** The line under the head and the room behind it, for `SHOT_LIMIT=1` (`SHOT_KIND`, else the merge line). */
export const shotAnswers: ShotAnswer[] = [
  { path: '/v1/limit', answer: () => (process.env.SHOT_LIMIT ? Response.json(limitReply(cureFixture())) : null) },
  {
    path: '/v1/bottleneck',
    answer: () =>
      process.env.SHOT_LIMIT
        ? Response.json(bottleneckFixture((process.env.SHOT_KIND as LimitKind | undefined) ?? 'merge'))
        : null,
  },
]
