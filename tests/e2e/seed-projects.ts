import type { SQL } from 'bun'

/** The project the project-page tests read: `argo` has open Issues and a digest from the other seeds, and gets a hygiene history and a monitor here. */
export const PROJECT = 'argo'
/** What `argo`'s project.yaml declares for the hygiene loop (global-setup.ts): one probe of its own, one built-in opted out of, with its reason. */
export const ARGO_PROJECT_YAML = `apiVersion: factory/v2
name: ${PROJECT}
hygiene:
  skip:
    - probe: browser
      reason: argo has no UI
  probes:
    - name: bundle
      target: bundle-size
`
/** The project the Projects table shows red (an open incident), so its Red filter has a row */
export const RED_PROJECT = 'harbor'
/** The owner's Herdr groups as the e2e server reads them (`FACTORY_PROJECT_GROUPS_FILE`); a repo none lists is Other */
export const PROJECT_GROUPS = {
  fallback: 'OTHER',
  groups: [
    { label: 'INFRA', members: ['harbor', 'atlas'] },
    { label: 'TOOLING', members: ['argo', 'beacon', 'cedar'] },
    { label: 'PERSONAL', members: ['orion', 'pearl', 'delta'] },
    { label: 'APPS', members: ['ember', 'flint', 'forge', 'gable', 'haven'] },
    { label: 'WORK', members: ['chat'] },
  ],
}
export const BROKEN_LINKS = 'Hygiene: broken links in docs/guide.md'

const HOUR = 3_600_000

/**
 * Two hygiene passes of `argo` as the loop stores them (the loop is off in the e2e world): an older clean one and the newest,
 * with a built-in probe that found, one that is clean, its declared probe red and left out by the cap, a finding intake
 * refused and one the document judgment filed. Plus the monitor route the door holds for it.
 */
export async function seedProjectPage(sql: SQL, now = new Date()): Promise<void> {
  const pass = (
    id: string,
    at: Date,
    report: object,
    filed: object[],
    overBudget: object[],
    failed: object[],
    judgment = { outcome: 'answered', attempts: 1, judgedAt: null, reason: 'read 3 documents', findings: [] },
  ) =>
    sql`INSERT INTO factory.hygiene_passes (id, repo, at, ref, report, judgment, filed, over_budget, failed)
      VALUES (${id}, ${PROJECT}, ${at}, ${'a'.repeat(40)}, ${JSON.stringify(report)}::text::jsonb, ${JSON.stringify(judgment)}::text::jsonb,
        ${JSON.stringify(filed)}::text::jsonb, ${JSON.stringify(overBudget)}::text::jsonb, ${JSON.stringify(failed)}::text::jsonb)`
  await pass(
    'hygiene_e2e_old',
    new Date(now.getTime() - 8 * 24 * HOUR),
    {
      ref: 'b'.repeat(40),
      runs: [{ probe: 'check', outcome: 'clean', detail: 'make check, 41s, exit 0' }],
      // the broken links have stood since this pass, so their age chip is the red one
      findings: [{ probe: 'links', key: 'links:docs/guide.md', title: BROKEN_LINKS, lines: [], count: 3 }],
      stale: [],
      slop: [],
    },
    [],
    [],
    [],
    { outcome: 'skipped', attempts: 1, judgedAt: null, reason: 'nothing to judge', findings: [] },
  )
  await pass(
    'hygiene_e2e_new',
    new Date(now.getTime() - 20 * HOUR),
    {
      ref: 'a'.repeat(40),
      runs: [
        { probe: 'check', outcome: 'clean', detail: 'make check, 52s, exit 0' },
        { probe: 'links', outcome: 'found', detail: '1 file with broken links' },
        { probe: 'deps', outcome: 'clean', detail: 'no outdated package' },
        { probe: 'retired', outcome: 'skipped', detail: 'no retired words listed' },
        { probe: 'advisories', outcome: 'failed', detail: 'no test slot' },
        { probe: 'probe', outcome: 'found', detail: 'bundle: make bundle-size, 3s, exit 1' },
      ],
      findings: [
        { probe: 'links', key: 'links:docs/guide.md', title: BROKEN_LINKS, lines: [], count: 3 },
        { probe: 'probe', key: 'probe:bundle', title: 'Hygiene: project probe bundle is red', lines: [], count: 1 },
        { probe: 'runrules', key: 'runrules', title: 'Hygiene: a run rule is broken', lines: [], count: 2 },
      ],
      stale: [{}, {}, {}],
      slop: [{}],
    },
    [
      { key: 'links:docs/guide.md', title: BROKEN_LINKS },
      { key: 'judgment:docs/ops.md', title: 'Hygiene: docs/ops.md names a removed command' },
    ],
    [{ key: 'probe:bundle', title: 'Hygiene: project probe bundle is red' }],
    [{ key: 'runrules', reason: 'intake refused the signal' }],
  )
  // argo's merge windows of the week: what Setup says of the wait to land
  for (const [hoursAgo, waited, held, exit] of [
    [5, 2, 7, 0],
    [29, 14, 9, 0],
    [53, 1, 6, 1],
    [77, 31, 11, 0],
  ] as const) {
    const released = new Date(now.getTime() - hoursAgo * HOUR)
    const acquired = new Date(released.getTime() - held * 60_000)
    await sql`INSERT INTO factory.merge_windows (project, requested_at, acquired_at, released_at, exit_code)
      VALUES (${PROJECT}, ${new Date(acquired.getTime() - waited * 60_000)}, ${acquired}, ${released}, ${exit})`
  }
  await sql`INSERT INTO factory.intake_door_routes (source, monitor, repo, quiet, last_event)
    VALUES ('kuma', 'argo web', ${PROJECT}, 3, 'up') ON CONFLICT (source, monitor) DO NOTHING`
  // the Projects table's red project: an incident open three days on one of its open Issues
  await sql`INSERT INTO factory.intake_incidents (issue_id, group_key, opened_at, last_alert_at)
    SELECT id, 'projects-e2e', ${new Date(now.getTime() - 72 * HOUR)}, ${new Date(now.getTime() - HOUR)}
    FROM factory.issues WHERE repo = ${RED_PROJECT} AND state <> 'closed' ORDER BY id LIMIT 1
    ON CONFLICT (issue_id) DO NOTHING`
  await seedHealth(sql, now)
}

/**
 * What `argo`'s Health tab shows: an open incident, an open regression, a finding with its Issue, a closed incident of a
 * healed regression and a script's fix. The two regressed Issues are written straight to the tables, with no row columns
 * filled, so the world's replay check leaves them alone.
 */
async function seedHealth(sql: SQL, now: Date): Promise<void> {
  const ago = (hours: number) => new Date(now.getTime() - hours * HOUR)
  const open = (await sql`
    SELECT id FROM factory.issues WHERE repo = ${PROJECT} AND state <> 'closed' ORDER BY id LIMIT 2`) as {
    id: string
  }[]
  const [incident, finding] = open.map((row) => row.id)
  if (!incident || !finding) throw new Error(`${PROJECT} has fewer than two open Issues`)
  const event = (issue: string, version: number, kind: string, at: Date, to: string, title: string) =>
    sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`event_health_${issue}_${version}`}, ${issue}, ${`health_${issue}_${version}`}, ${kind},
        ${JSON.stringify({ repo: PROJECT, title, kind: 'bug', origin: 'factory' })}::text::jsonb, 'factory', ${at}, 'applied', ${version}, ${to})`
  await sql`INSERT INTO factory.intake_incidents (issue_id, group_key, opened_at, last_alert_at)
    VALUES (${incident}, 'health-e2e', ${ago(5)}, ${ago(1)}) ON CONFLICT (issue_id) DO NOTHING`
  await sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key)
    VALUES (${finding}, 'hygiene', ${PROJECT}, 'links', 'links:docs/guide.md')`
  const regression = 'issue_9600'
  const healed = 'issue_9601'
  await sql`INSERT INTO factory.issues (id, repo, state, version, outcome)
    VALUES (${regression}, ${PROJECT}, 'queued', 2, NULL), (${healed}, ${PROJECT}, 'closed', 3, 'done')`
  await event(regression, 1, 'filed', ago(200), 'queued', 'Checkout totals off by one')
  await event(regression, 2, 'regressed', ago(96), 'queued', 'Checkout totals off by one')
  await event(healed, 1, 'filed', ago(150), 'queued', 'Login button did nothing')
  await event(healed, 2, 'regressed', ago(72), 'waiting', 'Login button did nothing')
  await event(healed, 3, 'closed', ago(48), 'closed', 'Login button did nothing')
  await sql`INSERT INTO factory.intake_incidents (issue_id, group_key, opened_at, last_alert_at)
    VALUES (${healed}, 'health-e2e-closed', ${ago(120)}, ${ago(100)}) ON CONFLICT (issue_id) DO NOTHING`
  await sql`UPDATE factory.hygiene_passes SET fixes = ${JSON.stringify([
    {
      key: 'links:docs/ops.md',
      outcome: 'fixed',
      detail: 'rewrote 2 links to the moved file',
      output: [],
      at: ago(20).toISOString(),
    },
  ])}::text::jsonb WHERE id = 'hygiene_e2e_new'`
}
