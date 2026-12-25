import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseOffers } from '@software-factory/accounts'
import { type Outcome, clean, finding, found, skipped } from './finding.ts'

const FILE = 'packages/accounts/src/offers.json'
/** A list read longer ago than this may miss an offer or name one that was changed. */
const STALE_DAYS = 7
const TODO =
  'Read the help page of each source and the article on limit resets (https://support.claude.com/en/articles/17007452), ' +
  'correct packages/accounts/src/offers.json and factors.json, and set checkedAt to the day you read them.'

/** The provider's offers are kept by hand, so the list says when it was last read and goes stale after a week. */
export async function offersProbe(path: string, now: Date): Promise<Outcome> {
  const text = await readFile(join(path, FILE), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (text === null) return skipped(`no ${FILE}`)
  const offers = parseOffers(text)
  const age = offers.checkedAt ? Math.floor((now.getTime() - Date.parse(offers.checkedAt)) / 86_400_000) : null
  if (age !== null && age <= STALE_DAYS) return clean(`${FILE} checked ${offers.checkedAt}`)
  const why = offers.warning ?? `${FILE} was last checked ${offers.checkedAt}, ${age} days ago.`
  return found(why, [
    finding(
      'offers',
      'offers:stale',
      'Hygiene: the offers list was not checked for a week',
      [why, TODO, ...offers.list.map((o) => `${o.id}: ${o.source}`)],
      1,
    ),
  ])
}
