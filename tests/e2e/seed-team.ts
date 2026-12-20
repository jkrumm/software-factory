import type { SQL } from 'bun'

const HOUR_MS = 3_600_000

/**
 * The team record as the Pulse reads it: the Queue Manager in a shift after one that acted (a lit lamp), the Basalt
 * Maintainer after a shift that ended nothing (a grey line). The lines follow the charters' format at its live length.
 */
export async function seedTeam(sql: SQL, now = new Date()): Promise<void> {
  const events = [
    {
      member: 'queue-manager',
      kind: 'shift_logged',
      hoursAgo: 3,
      payload: {
        shift: '1',
        endState: 'acted',
        line: 'Queue Manager - stale waits 28 to 3 - oldest: 41, no setter, waits on the owner - runs dry first: argo, 0.4 d - burst: 3 harbor Issues distinct, none cancelled',
      },
    },
    { member: 'queue-manager', kind: 'shift_started', hoursAgo: 0.1, payload: { shift: '2' } },
    {
      member: 'basalt-maintainer',
      kind: 'shift_logged',
      hoursAgo: 6,
      payload: {
        shift: '1',
        endState: 'nothing',
        line: 'Basalt Maintainer - untagged waivers 73 to 73 - release lag: basalt-ui, 0 d - consumer asks: 45% of library dollars - next: nothing to release',
      },
    },
  ]
  for (const [i, event] of events.entries()) {
    await sql`
      INSERT INTO factory.team_events (key, member, kind, payload, at)
      VALUES (${`e2e-team-${i}`}, ${event.member}, ${event.kind}, ${JSON.stringify(event.payload)}::text::jsonb,
        ${new Date(now.getTime() - event.hoursAgo * HOUR_MS)})`
  }
}

/**
 * Five of the world's Issues filed by an agent, so the Agents section shows rows: the loop that filed an Issue is
 * the `loop` of its `filed` event, a member's the actor of that event. A test of the page reads these through
 * `/v1/agents`; nothing else depends on who filed them.
 */
export async function seedAgentFilings(sql: SQL): Promise<void> {
  const filers = [
    { loop: 'hygiene' },
    { loop: 'hygiene' },
    { loop: 'friction' },
    { member: 'queue-manager' },
    { member: 'queue-manager' },
  ]
  const rows = await sql`
    SELECT id FROM factory.issue_events
    WHERE kind = 'filed' AND result = 'applied' AND actor NOT LIKE 'team:%' AND payload->>'loop' IS NULL
    ORDER BY id LIMIT ${filers.length}`
  for (const [i, row] of rows.entries()) {
    const filer = filers[i]
    if (!filer) continue
    if ('loop' in filer) {
      await sql`UPDATE factory.issue_events SET payload = payload || ${JSON.stringify({ loop: filer.loop })}::text::jsonb WHERE id = ${row.id}`
    } else {
      await sql`UPDATE factory.issue_events SET actor = ${`team:${filer.member}`} WHERE id = ${row.id}`
    }
  }
}
