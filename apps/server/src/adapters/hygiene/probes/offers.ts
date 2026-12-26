import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { offerRuns, parseOffers } from '@software-factory/accounts'
import { type Outcome, clean, finding, found, skipped } from './finding.ts'

const FILE = 'packages/accounts/src/offers.json'
/** A list read longer ago than this may miss an offer or name one that was changed. */
const STALE_DAYS = 7
const TODO =
  'Read the help page of each source and the article on limit resets (https://support.claude.com/en/articles/17007452), ' +
  'correct packages/accounts/src/offers.json (with words, one short line in his time zone) and factors.json, and set checkedAt to the day you read them.'

/** The provider's offers are kept by hand, so the list says when it was last read and goes stale after a week. */
export async function offersProbe(path: string, now: Date): Promise<Outcome> {
  const text = await readFile(join(path, FILE), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (text === null) return skipped(`no ${FILE}`)
  const offers = parseOffers(text)
  const age = offers.checkedAt ? Math.floor((now.getTime() - Date.parse(offers.checkedAt)) / 86_400_000) : null
  // a running offer with no line for a person is left off the page, so this look names it
  const mute = offers.list.filter((o) => !o.words && offerRuns(o, now.getTime())).map((o) => o.id)
  const stale = age === null || age > STALE_DAYS
  if (!stale && mute.length === 0) return clean(`${FILE} checked ${offers.checkedAt}`)
  const why = stale
    ? (offers.warning ?? `${FILE} was last checked ${offers.checkedAt}, ${age} days ago.`)
    : `${FILE} has no words for a person on: ${mute.join(', ')}.`
  return found(why, [
    finding(
      'offers',
      stale ? 'offers:stale' : 'offers:words',
      stale
        ? 'Hygiene: the offers list was not checked for a week'
        : 'Hygiene: a running offer has no words for the page',
      [why, TODO, ...offers.list.map((o) => `${o.id}: ${o.source}`)],
      1,
    ),
  ])
}
