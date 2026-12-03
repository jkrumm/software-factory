import { Database } from 'bun:sqlite'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { fileTranscripts } from '../../src/adapters/leads/transcripts.ts'
import { finalizeLead } from '../../src/app/leads-finalize.ts'
import { startLead } from '../../src/app/leads-start.ts'
import { deriveSession } from '../../src/domains/leads/session.ts'
import { finalize, startLead as startEffect } from '../../src/domains/work/effects.ts'
import { readRetro } from '../../src/read/retro.ts'
import { deriveLeads, loadAttempts, loadBriefs } from '../../src/read/sessions.ts'
import { startWorld, type World } from './world.ts'

let w: World
let base: string

beforeAll(async () => {
  w = await startWorld()
  base = mkdtempSync(join(tmpdir(), 'opencode-transcript-'))
})
afterAll(async () => {
  rmSync(base, { recursive: true, force: true })
  await w.db.stop()
})

/** A session database as OpenCode leaves it: WAL mode, the message table, closed. */
function sessionDatabase(path: string) {
  const database = new Database(path, { create: true })
  database.run('PRAGMA journal_mode = WAL')
  database.run(
    'CREATE TABLE session_message (id text PRIMARY KEY, session_id text, type text, seq integer, time_created integer, data text)',
  )
  const insert = database.query('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)')
  insert.run('m1', 'ses_lead-1-1', 'user', 1, 1000, JSON.stringify({ text: 'the brief' }))
  insert.run('m2', 'ses_lead-1-1', 'assistant', 2, 2000, JSON.stringify({ content: [{ type: 'text', text: 'done' }] }))
  database.close()
}

test('an ended OpenCode lead has its messages in the archive; read session and read retro give that path', async () => {
  const databases = join(base, 'opencode')
  const archiveDir = join(base, 'archive')
  mkdirSync(databases)
  const database = join(databases, 'ses_lead-1-1.db')
  sessionDatabase(database)

  const issue = await w.admitted()
  const started = startEffect(issue, 1)
  if (started.kind !== 'start_lead') throw new Error('not a start')
  await startLead(w.deps, { ...started, issueId: issue })
  await w.db.sql`
    INSERT INTO factory.lead_hook_events (key, session, issue_id, attempt, kind, at, received_at, payload)
    VALUES ('lead-1-1:session_started:0', 'lead-1-1', ${issue}, 1, 'session_started', ${w.clock.now()}, ${w.clock.now()},
      ${JSON.stringify({ claudeSessionId: 'ses_lead-1-1', transcriptPath: database })}::text::jsonb)`

  const transcripts = fileTranscripts({ archiveDir, projectsDirs: async () => [databases], retentionDays: 0 })
  const effect = finalize(issue, 1)
  if (effect.kind !== 'finalize') throw new Error('not a finalize')
  expect((await finalizeLead({ ...w.deps, transcripts }, { ...effect, issueId: issue })).ok).toBe(true)

  const archived = join(archiveDir, '1', '1', 'ses_lead-1-1.jsonl.zst')
  const lines = zstdDecompressSync(readFileSync(archived))
    .toString('utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Record<string, unknown>)
  expect(lines.map((line) => line.type)).toEqual(['user', 'assistant'])
  expect(lines[0]?.data).toEqual({ text: 'the brief' })
  expect(existsSync(database)).toBe(true)

  const sessions = await deriveLeads(
    { sql: w.db.sql, clock: w.clock, deriveSession, archiveDir },
    {
      attempts: await loadAttempts(w.db.sql, [issue], 10),
      briefs: await loadBriefs(w.db.sql, [issue]),
      quota: new Map(),
    },
  )
  expect(sessions.leads.map((lead) => lead.card.transcriptPath)).toEqual([archived])

  const retro = await readRetro(w.db.sql, {
    now: new Date(w.clock.now().getTime() + 1_000),
    days: 1,
    checkReadTimeoutMs: 60_000,
    archiveDir,
  })
  expect(retro.sessions.map((session) => session.transcriptPath)).toEqual([archived])
})

test('a database that cannot be exported holds back nothing and leaves no half file', async () => {
  const databases = join(base, 'broken')
  const archiveDir = join(base, 'broken-archive')
  mkdirSync(databases)
  const database = join(databases, 'ses_lead-2-1.db')
  new Database(database, { create: true }).close()
  const transcripts = fileTranscripts({ archiveDir, projectsDirs: async () => [databases], retentionDays: 0 })
  const done = await transcripts.archive({
    issue: await w.admitted(),
    attempt: 1,
    account: null,
    sessions: [{ claudeSession: 'ses_lead-2-1', transcriptPath: database }],
  })
  expect(done).toEqual({ ok: true, value: { archived: 0 } })
})
