import { whenWords } from '@software-factory/contract'
import { type Offer, offerRuns } from '@software-factory/accounts'
import type { AccountsView } from '@software-factory/contract'
import { hostTimeZone, hourIn } from '../domains/capacity/away.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import type { Clock } from '../kernel/clock.ts'
import type { CheckpointUses } from './checkpoints-uses.ts'

// An unused free reset that is about to lapse is one Errand of the owner, per offer and account: using it is a click on
// claude.ai. It closes when the reset ledger shows the reset, and expires with the offer.

/** How long before its end an unused reset is worth his minute. */
const ENDS_WITHIN_MS = 24 * 3_600_000
/** Below this weekly percent a reset gives back too little to ask him for it. */
const WEEKLY_ABOVE = 60
/** The hours of his day an Errand is raised in. */
const FROM_HOUR = 8
const UNTIL_HOUR = 22
const KEY_PREFIX = 'account-reset:'

export interface ResetErrandDeps {
  clock: Clock
  /** the owner's time zone; default: the host's */
  zone?: string
  /** the offers this build ships with */
  offers: () => readonly Offer[]
  accounts: () => Promise<Result<AccountsView, PortError>>
  uses: Pick<CheckpointUses, 'requestErrand' | 'errands' | 'resolveErrand'>
}

const weeklyOf = (row: AccountsView['accounts'][number]): number | null => {
  const percent = row.limits.find((limit) => limit.kind === 'weekly_all')?.percent
  return typeof percent === 'number' ? percent : null
}

/** One pass: closes what the ledger shows as used, then asks for what lapses within a day. */
export async function resetErrandsPass(
  deps: ResetErrandDeps,
): Promise<Result<{ raised: number; closed: number }, PortError>> {
  const now = deps.clock.now()
  const running = deps.offers().filter((o) => o.kind === 'reset' && offerRuns(o, now.getTime()))
  const none = { raised: 0, closed: 0 }
  // no reset runs: nothing to ask, and an open Errand of one that ended expires by itself
  if (!running.length) return ok(none)
  const listed = await deps.uses.errands({ limit: 500 })
  if (!listed.ok) return err(portError('unreadable', 'the Errands could not be read'))
  const mine = listed.value.filter((errand) => errand.requestKey?.startsWith(KEY_PREFIX))
  const hour = hourIn(now, deps.zone ?? hostTimeZone())
  const due =
    hour >= FROM_HOUR && hour < UNTIL_HOUR ? running.filter((o) => o.to - now.getTime() <= ENDS_WITHIN_MS) : []
  if (!due.length && !mine.some((errand) => !errand.doneAt)) return ok(none)

  const view = await deps.accounts()
  if (!view.ok) return view
  // only a certain use counts: a "maybe" asks again (his minute) and never closes, or a reset could lapse unasked
  const used = new Map(view.value.offers?.map((o) => [o.id, new Set(o.used)]))
  let { raised, closed } = none
  // one Errand that fails holds back none of the others
  const failed: string[] = []

  for (const errand of mine) {
    if (errand.doneAt) continue
    const [offer = '', account = ''] = (errand.requestKey ?? '').slice(KEY_PREFIX.length).split(':')
    if (!used.get(offer)?.has(account)) continue
    const done = await deps.uses.resolveErrand({ id: errand.id, why: 'the reset ledger shows the reset' })
    if (!done.ok) failed.push(`resolve ${errand.id}: ${JSON.stringify(done.error)}`)
    else if (done.value) closed += 1
  }

  for (const offer of due) {
    const spent = used.get(offer.id)
    // an offer the view does not name was read without the history: nothing says who used it
    if (!spent || (offer.accounts !== 'all' && spent.size >= offer.accounts)) continue
    for (const row of view.value.accounts) {
      const key = `${KEY_PREFIX}${offer.id}:${row.id}`
      // asked once: what he closed stays closed
      if (!row.enabled || spent.has(row.id) || (weeklyOf(row) ?? 0) <= WEEKLY_ABOVE) continue
      if (mine.some((errand) => errand.requestKey === key)) continue
      const asked = await deps.uses.requestErrand({
        raw: {
          text: [
            `Use the free reset on account ${row.id}`,
            offer.note,
            '',
            `Press it before it lapses unused on ${whenWords(new Date(offer.to))}. This account is over ${WEEKLY_ABOVE} % of its week.`,
            '',
            'About 1 minute:',
            '1. Open claude.ai, signed in as that account.',
            '2. Go to Settings > Usage > Limit resets.',
            '3. Tap "Reset for free".',
            '',
            'The factory closes this when the reset shows in its ledger. If it does not, mark it done.',
          ].join('\n'),
          key,
          source: 'factory-accounts',
          where: 'any',
          need: 'hands',
          expires: new Date(offer.to).toISOString(),
        },
      })
      if (!asked.ok) failed.push(`${key}: ${JSON.stringify(asked.error)}`)
      else raised += 1
    }
  }
  return failed.length ? err(portError('refused', failed.join('; '))) : ok({ raised, closed })
}
