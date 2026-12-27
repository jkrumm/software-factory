import type { Page } from '@playwright/test'
import type { IssueSpans } from '@software-factory/contract'
import type { ShotAnswer } from './shot-answers.ts'

/**
 * Answers of `GET /v1/issues/:id/spans` for "Its way": the seeded world has no minutes of its own, so the pages read these.
 * Times hang on one clock, `START`, a minute at a time.
 */
const START = Date.UTC(2026, 11, 25, 10, 44, 0)
const at = (minute: number, second = 0): string => new Date(START + (minute * 60 + second) * 1000).toISOString()

type Raw = IssueSpans['attempts'][number]['spans'][number]
const of = (kind: Raw['kind'], from: string, to: string | null, extra: Partial<Raw> = {}): Raw => ({
  kind,
  from,
  to,
  why: null,
  name: null,
  machine: null,
  source: 'lead_hook_events',
  ...extra,
})

const attempt = (number: number, spans: Raw[]) => ({
  attempt: number,
  branch: `factory/1-${number}`,
  startedAt: null,
  spans,
})

const usual = { changes: 12, minutes: 38, kinds: { review: 340, check: 420, ci: 610, merge_line: 180, live: 240 } }

const base = (issue: string, spans: Raw[][], extra: Partial<IssueSpans> = {}): IssueSpans => ({
  issue,
  repo: 'basalt-ui',
  state: 'closed',
  at: at(101),
  note: '',
  attempts: spans.map((own, i) => attempt(i + 1, own)),
  lost: [],
  lostMinutes: 0,
  lostSentence: null,
  split: {},
  usual,
  station: null,
  unknown: [],
  ...extra,
})

const work: Raw[] = [
  of('wait_start', at(0), at(1), { why: 'aim', name: 'two leads start in two minutes' }),
  of('agent', at(1), at(18), { why: 'turn_ended' }),
  of('review', at(18), at(24), { source: 'quality_evidence', why: 'clean' }),
  of('check', at(19), at(23), { name: 'basalt-ui test', machine: 'vps', why: 'passed' }),
  of('ci', at(24), at(34), { name: 'CI', machine: 'github', why: 'success', source: 'ci_runs' }),
  of('merge_line', at(34), at(36), { source: 'merge_windows', why: 'got the window' }),
  of('merge_window', at(36), at(38), { source: 'merge_windows', why: 'released' }),
  of('live', at(38), at(43), { source: 'quality_ships', why: 'ship' }),
  of('watch', at(43), at(43, 33), { source: 'quality_watches', why: 'passed' }),
]

export const WAY = {
  clean: (issue: string) => base(issue, [work]),
  /** the case of `ov-ship-lost`: a known red, the same red again, and a green nobody read */
  three: (issue: string) =>
    base(
      issue,
      [
        [
          of('agent', at(0), at(17, 19)),
          of('review', at(18), at(21), { source: 'quality_evidence', why: 'clean' }),
          of('ci', at(21, 30), at(31, 42), { name: 'CI', machine: 'github', why: 'success', source: 'ci_runs' }),
          of('merge_line', at(33), at(41), { source: 'merge_windows', why: 'gave up' }),
          of('ci', at(40), at(44), { name: 'CI', machine: 'github', why: 'failure', source: 'ci_runs' }),
          of('merge_line', at(44, 0), at(56), { source: 'merge_windows', why: 'got the window' }),
          of('ci', at(55, 36), at(62, 19), { name: 'CI', machine: 'github', why: 'failure', source: 'ci_runs' }),
          of('ci', at(66), at(73, 28), { name: 'CI', machine: 'github', why: 'success', source: 'ci_runs' }),
          of('merge_line', at(78), at(92), { source: 'merge_windows', why: 'got the window' }),
          of('live', at(94), at(99), { source: 'quality_ships', why: 'ship' }),
          of('watch', at(99), at(99, 33), { source: 'quality_watches', why: 'passed' }),
        ],
      ],
      {
        lost: [
          {
            from: at(44),
            to: at(55, 36),
            cause: 'known_red',
            words: 'a known red waited for its agent',
            repair: { issue: 'issue_1', state: 'live', since: at(101) },
          },
          {
            from: at(55, 36),
            to: at(62, 19),
            cause: 'same_red',
            words: 'the same red ran again',
            repair: { issue: 'issue_2', state: 'open', since: null },
          },
          {
            from: at(73, 28),
            to: at(77, 43),
            cause: 'no_answer',
            words: 'a green CI was not read, the GitHub reads of the hour were used up',
            repair: null,
          },
        ],
        lostMinutes: 22.6,
        lostSentence: '11 min 36 s were lost because a known red waited for its agent.',
      },
    ),
  twoAttempts: (issue: string) =>
    base(issue, [
      [of('agent', at(0), at(12), { why: 'pane_gone' })],
      [of('agent', at(30), at(44)), of('ci', at(44), at(54), { why: 'success', source: 'ci_runs' })],
    ]),
  running: (issue: string) =>
    base(issue, [[of('agent', at(0), null)]], {
      state: 'working',
      at: at(14),
      station: { kind: 'agent', since: at(0), on: 'an open turn of the lead' },
    }),
  unknown: (issue: string) =>
    base(issue, [[of('agent', at(0), at(9))]], {
      unknown: [{ kind: 'live', why: 'a ship was never seen live' }],
    }),
} satisfies Record<string, (issue: string) => IssueSpans>

/** The spans read of every Issue answers with this case from now on. */
export async function routeWay(page: Page, answer: keyof typeof WAY): Promise<void> {
  await page.route(/\/v1\/issues\/\d+\/spans$/, async (route) => {
    const issue = `issue_${/issues\/(\d+)\/spans/.exec(route.request().url())?.[1] ?? '1'}`
    await route.fulfill({ json: WAY[answer](issue) })
  })
}

const SPANS = /^\/v1\/issues\/(\d+)\/spans$/

/** `GET /v1/issues/:id/spans` for the shots: the three-ring case for any Issue. */
export const shotAnswers: ShotAnswer[] = [
  { path: SPANS, answer: ({ url }) => Response.json(WAY.three(`issue_${SPANS.exec(url.pathname)?.[1]}`)) },
]
