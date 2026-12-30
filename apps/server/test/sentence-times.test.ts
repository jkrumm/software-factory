// scans: apps/server/src apps/cli/src apps/console/src packages/contract/src
import { expect, test } from 'bun:test'
import { join } from 'node:path'
import { dayWords, type WaitTime, waitTimeWords, whenWords } from '@software-factory/contract'
import { rhythmPlain } from '../../cli/src/plain-forms.ts'

/**
 * No sentence that leaves the server carries an ISO stamp or `UTC`: a time is `whenWords` or `dayWords`. The walk reads
 * every source line that puts a stamp into a string. A line below is allowed only because no person reads it as a
 * sentence; a new one says which of these it is.
 */
const ROOT = join(import.meta.dir, '../../..')
const DIRS = ['apps/server/src', 'apps/cli/src', 'apps/console/src', 'packages/contract/src']

/** A stamp inside a template literal, or the zone's name inside a string. */
const STAMP =
  /\$\{[^}]*(toISOString\(|\b(iso|utc|minute)\()|\.slice\((0|11), 1[69]\)(\.replace\('T', ' '\))?\}Z|[`'"][^`'"]*\bUTC\b[^`'"]*[`'"]/

// By file: what a line holding a stamp there must contain. Each list says why no person reads it as a sentence.

/** what a program reads: a key or an id, an argument of another program, a log stamp, SQL */
const KEYS_AND_INPUT: Record<string, readonly string[]> = {
  'apps/console/src/lib/places.ts': ['key:'],
  'apps/cli/src/mark-doctor.ts': ['[probe]'],
  'apps/console/src/components/overview/clock.tsx': ['key={'],
  'apps/console/src/lib/now.ts': ['Math.floor(ms / size)'],
  'apps/server/src/adapters/git/deploys.ts': ['--since='],
  'apps/server/src/adapters/hygiene/fix-commits.ts': ['--since='],
  'apps/server/src/adapters/intake/github.ts': ['&since='],
  'apps/server/src/adapters/otel/console.ts': ['atStart'],
  'apps/server/src/adapters/postgres/test-results.ts': ['AT TIME ZONE'],
  'apps/server/src/adapters/selfwatch/github.ts': ['actions/runs'],
  'apps/server/src/app/loops/throughput.ts': ['nightly:'],
  'apps/server/src/app/macbook-mode.ts': ['macbook-mode:'],
  'apps/server/src/domains/capacity/places-override.ts': ['queue'],
  'apps/server/src/domains/capacity/queue-next.ts': ['next-'],
  'apps/server/src/domains/threads/ending.ts': ['END_IDS'],
  'apps/server/src/read/capacity-loop.ts': ['AT TIME ZONE'],
  'apps/server/src/read/faults.ts': ['id:'],
  'apps/server/src/read/friction.ts': ['api_transient:'],
  'apps/server/src/read/places.ts': ['date_trunc'],
  'apps/server/src/read/queue-time.ts': ['AT TIME ZONE'],
  'apps/server/src/read/throughput-answers.ts': ['AT TIME ZONE'],
  'apps/server/src/read/week-spend.ts': ['::date'],
  'apps/server/src/domains/capacity/admission.ts': ['Words('],
}

/** a command to run as it is, or the format a flag takes */
const COMMANDS: Record<string, readonly string[]> = {
  'apps/cli/src/away-check.ts': ['factory away set'],
  'apps/server/src/app/capacity-queue.ts': ['an ISO time'],
  'apps/server/src/domains/capacity/away.ts': ['factory away set', 'an ISO time', '--from'],
  'apps/server/src/domains/checkpoints/artifact.ts': ['changedSinceSeen'],
  'packages/contract/src/limits.ts': ['an hour in UTC'],
}

/** the reference of a field that is a UTC day or hour: what it counts, no time of a thing */
const UTC_FIELDS: Record<string, readonly string[]> = {
  'apps/cli/src/filing.ts': ['UTC day'],
  'apps/server/src/api/limits.ts': ['(UTC)'],
  'apps/server/src/api/read-models.ts': ['UTC day'],
  'apps/server/src/api/read-roadmap.ts': ['UTC days'],
  'packages/contract/src/filing.ts': ['midnight UTC'],
  'packages/contract/src/plan-roadmap.ts': ['a UTC day'],
  'packages/contract/src/roadmap.ts': ['a UTC day'],
  'packages/contract/src/ship-split.ts': ['a UTC day'],
}

/** an agent's own evidence: a lead's brief, a member's packet, a chat agent's messages, a finding's data lines */
const AGENT_EVIDENCE: Record<string, readonly string[]> = {
  'apps/server/src/domains/capacity/slots.ts': ['Test slot holds', 'text.slice(11, 19)'],
  'apps/server/src/app/team-shifts.ts': ['wake.reason'],
  'apps/server/src/compose-packet.ts': ['packet: shift'],
  'apps/server/src/domains/checkpoints/permission.ts': ['word.words'],
  'apps/server/src/domains/checkpoints/recheck.ts': ['event.actor'],
  'apps/server/src/domains/improve/overload.ts': ['iso('],
  'apps/server/src/domains/improve/selfwatch.ts': ['iso('],
  'apps/server/src/domains/improve/standing.ts': ['iso('],
  'apps/server/src/domains/improve/throughput.ts': ['r.name'],
  'apps/server/src/domains/intake/evidence.ts': ['event.status'],
  'apps/server/src/domains/leads/brief.ts': ['toISOString'],
  'apps/server/src/domains/marks/route.ts': ['mark.comment'],
  'apps/server/src/domains/quality/watch.ts': ['alert.subject'],
  'apps/server/src/read/thread-state.ts': ['message.storedAt'],
  'apps/server/src/read/throughput-loop.ts': ['row.at'],
  'packages/contract/src/threads.ts': ['UTC'],
}

const ALLOWED = [KEYS_AND_INPUT, COMMANDS, UTC_FIELDS, AGENT_EVIDENCE]

async function found(): Promise<string[]> {
  const hits: string[] = []
  for (const dir of DIRS) {
    for await (const path of new Bun.Glob('**/*.{ts,tsx}').scan({ cwd: join(ROOT, dir) })) {
      if (path.includes('.gen.') || path.startsWith('generated/') || path.includes('/generated/')) continue
      const file = `${dir}/${path}`
      const lines = (await Bun.file(join(ROOT, file)).text()).split('\n')
      for (const line of lines) {
        const code = line.trim()
        if (code.startsWith('*') || code.startsWith('//') || code.startsWith('/*')) continue
        if (!STAMP.test(code) || /Date\.UTC|getUTC|key\(|Key\b|timeZone: 'UTC'/.test(code)) continue
        if (ALLOWED.some((list) => list[file]?.some((part) => code.includes(part)))) continue
        hits.push(`${file}: ${code}`)
      }
    }
  }
  return hits.sort()
}

test('no text builder writes a time as a stamp or names UTC', async () => {
  expect(await found()).toEqual([])
})

test('a time in words has no stamp and no zone', () => {
  const words = whenWords('2026-12-29T23:51:00Z', { now: new Date('2026-12-28T22:00:00Z'), timeZone: 'Europe/Berlin' })
  expect(words).toBe('Wed 30 Dec, 00:51')
})

// a field that already holds a stamp passes the walk: these render the plain answers that once printed one
test('a plain answer with a time of its own says it in words', () => {
  const at = '2026-12-29T09:00:00.000Z'
  const text = rhythmPlain({ thread: 1, rhythm: { every: '1d', from: null, to: null, until: '2027-01-02', next: at } })
  expect(text).toBe(`chat 1 looks every 1d until ${dayWords('2027-01-02')}; next ${whenWords(at)}`)
})

test('a date without a time names the same day in every zone', () => {
  for (const timeZone of ['America/Los_Angeles', 'Europe/Berlin', 'Pacific/Auckland'])
    expect(dayWords('2026-11-13', { timeZone, now: new Date('2026-11-01T00:00:00Z') })).toBe('Fri 13 Nov')
})

const BERLIN = { now: new Date('2026-12-28T22:00:00Z'), timeZone: 'Europe/Berlin' }
const hold: WaitTime = {
  kind: 'hold',
  issue: 'issue_12406',
  title: "A test run's results cost a fifth",
  short: "A test run's results cost a fifth",
  days: 2,
  live: true,
  endsAt: '2026-12-29T23:51:00Z',
}

test('a hold says when it starts, after what, in the reader own zone', () => {
  expect(waitTimeWords(hold, BERLIN)).toBe(
    "Starts Wed 30 Dec, 00:51, two days after A test run's results cost a fifth is live",
  )
  expect(waitTimeWords(hold, { ...BERLIN, timeZone: 'America/New_York' })).toStartWith('Starts Tue 29 Dec, 18:51,')
})

test('a hold with its title withheld names the blocker by number', () => {
  expect(waitTimeWords({ ...hold, title: null, short: null }, BERLIN)).toContain('after Issue 12406 is live')
})
