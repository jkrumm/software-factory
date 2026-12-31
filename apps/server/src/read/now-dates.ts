import {
  type AccountsView,
  type GithubHour,
  NOW_DATES,
  type NowDate,
  type RunwayDated,
} from '@software-factory/contract'

/** The stored dates ahead of `GET /v1/now` (`NowModel.dates`): pure over the facts, soonest first, none past. */

export interface DateFacts {
  now: Date
  /** dates later than this far ahead are left out */
  aheadMs: number
  zone: string
  /** null: the accounts were not read, so neither offers nor resets are known */
  accounts: Pick<AccountsView, 'accounts' | 'offers'> | null
  github: readonly GithubHour[]
  /** open owner gates with a default that is still to be taken */
  gates: readonly { due: Date }[]
  /** when a drain of the whole queue ends; null or absent: none does */
  drainEnd?: Date | null | undefined
  /** waits of open plans that end on a date */
  dated: readonly {
    ref: string
    project: string
    title: string
    date: string
    his: boolean
    by: string
    of: RunwayDated['kind']
  }[]
}

/**
 * One entry per wait: every Issue behind one root carries its date, so the root's own stands for them all; and a wait on
 * him that ends when an owner gate's default is taken is that gate's date, not a second one under the Issue's title.
 */
function ownWaits(dated: DateFacts['dated'], gates: DateFacts['gates']): DateFacts['dated'] {
  const taken = new Set(gates.map((gate) => gate.due.getTime()))
  const waits = new Map<string, DateFacts['dated'][number]>()
  for (const wait of dated) {
    if (wait.his && taken.has(Date.parse(wait.date))) continue
    const key = `${wait.by} ${wait.date}`
    if (wait.ref === wait.by || !waits.has(key)) waits.set(key, wait)
  }
  return [...waits.values()]
}

const RESET_PAGE = 'https://claude.ai/settings/usage'
const WORDS_MAX = 48

const cut = (words: string): string =>
  words.length <= WORDS_MAX ? words : `${words.slice(0, WORDS_MAX - 1).trimEnd()}…`
const dayKey = (at: Date, zone: string): string => new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(at)

function accountDates(accounts: NonNullable<DateFacts['accounts']>): NowDate[] {
  const enabled = accounts.accounts.filter((account) => account.enabled)
  const offers = (accounts.offers ?? []).flatMap((offer): NowDate[] => {
    if (offer.kind === 'price')
      return [
        {
          at: offer.to,
          kind: 'offer_end',
          words: cut(offer.words ?? 'an offer ends'),
          needsHim: false,
          target: '/limits/subscriptions',
        },
      ]
    const used = new Set(offer.used)
    const spent = offer.accounts !== 'all' && used.size >= offer.accounts
    if (spent || enabled.every((account) => used.has(account.id))) return []
    return [{ at: offer.to, kind: 'reset_offer', words: 'your free reset ends', needsHim: true, target: RESET_PAGE }]
  })
  const resets = enabled.flatMap((account): NowDate[] =>
    account.weeklyResetsAt
      ? [
          {
            at: account.weeklyResetsAt,
            kind: 'account_reset',
            words: `${account.id} starts a new week`,
            needsHim: false,
            target: '/limits/subscriptions',
          },
        ]
      : [],
  )
  return [...offers, ...resets]
}

export function datesOf({ now, aheadMs, zone, accounts, github, gates, dated, drainEnd }: DateFacts): NowDate[] {
  const spent = github.findLast((hour) => Date.parse(hour.resetAt) > now.getTime() && hour.used >= hour.limit)
  const all: NowDate[] = [
    ...(accounts ? accountDates(accounts) : []),
    ...(drainEnd
      ? [
          {
            at: drainEnd.toISOString(),
            kind: 'drain_end' as const,
            words: 'new work starts again',
            needsHim: false,
            target: '/limits',
          },
        ]
      : []),
    ...(spent
      ? [
          {
            at: spent.resetAt,
            kind: 'github' as const,
            words: 'GitHub reads again',
            needsHim: false,
            target: '/limits/machines/github-reads',
          },
        ]
      : []),
    ...gates.map((gate) => ({
      at: gate.due.toISOString(),
      kind: 'gate' as const,
      words: 'your default is taken',
      needsHim: true,
      target: '/yours',
    })),
    ...ownWaits(dated, gates).flatMap((wait): NowDate[] =>
      dayKey(new Date(wait.date), zone) === dayKey(now, zone)
        ? [
            {
              at: wait.date,
              kind: wait.of === 'plan_start' || wait.of === 'measurement_end' ? wait.of : 'dated',
              words: cut(wait.title),
              needsHim: wait.his,
              target: wait.ref.startsWith('issue_')
                ? `/issues/${wait.ref.slice('issue_'.length)}`
                : `/projects/${wait.project}/plan`,
            },
          ]
        : [],
    ),
  ]
  return all
    .filter((date) => {
      const at = Date.parse(date.at)
      return at > now.getTime() && at <= now.getTime() + aheadMs
    })
    .toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.words.localeCompare(b.words))
    .slice(0, NOW_DATES)
}
