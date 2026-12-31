import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { randomBytes } from 'node:crypto'
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { fileTranscriptTails, fileTranscripts } from '../../src/adapters/leads/transcripts.ts'
import { issueId } from '../../src/kernel/ids.ts'
import { ok } from '../../src/kernel/result.ts'
import { archivedTranscript, transcriptPathNow } from '../../src/kernel/transcript-archive.ts'

let base: string
let projects: string
let archive: string
const DAY = 86_400_000
const NOW = new Date('2026-11-21T12:00:00Z')

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'transcripts-'))
  projects = join(base, 'projects')
  archive = join(base, 'archive')
  mkdirSync(projects, { recursive: true })
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

const store = (retentionDays = 90, maxBytes = 0) =>
  fileTranscripts({
    archiveDir: archive,
    projectsDirs: async () => [projects],
    retentionDays,
    maxBytes,
    now: () => NOW,
  })

/** An archived attempt of random bytes (they do not compress away), with a subagent's file. */
function packedArchive(issue: number, ageDays: number) {
  const dir = join(archive, String(issue), '1')
  mkdirSync(join(dir, 's1', 'subagents'), { recursive: true })
  writeFileSync(join(dir, 's1.jsonl.zst'), randomBytes(64 * 1024))
  writeFileSync(join(dir, 's1', 'subagents', 'agent-a.jsonl.zst'), randomBytes(64 * 1024))
  const at = new Date(NOW.getTime() - ageDays * DAY)
  utimesSync(dir, at, at)
  return dir
}

const line = (text: string) =>
  `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })}\n`

/** A finished factory attempt's Claude project directory: one transcript and a subagent's. */
function project(issue: number, attempt: number, session = 's1', body = line('hello')) {
  const dir = join(projects, `-work-repo--claude-worktrees-factory-${issue}-${attempt}`)
  mkdirSync(join(dir, session, 'subagents'), { recursive: true })
  writeFileSync(join(dir, `${session}.jsonl`), body)
  writeFileSync(join(dir, session, 'subagents', 'agent-a.jsonl'), line('sub'))
  return { dir, transcript: join(dir, `${session}.jsonl`) }
}

/** An attempt's archive as `archive` leaves it: a transcript and a subagent's (the content is not read back). */
function archivedDir(issue: number, attempt: number, ageDays: number) {
  const dir = join(archive, String(issue), String(attempt))
  mkdirSync(join(dir, 's1', 'subagents'), { recursive: true })
  writeFileSync(join(dir, 's1.jsonl.zst'), 'packed')
  writeFileSync(join(dir, 's1', 'subagents', 'agent-a.jsonl.zst'), 'packed')
  const at = new Date(NOW.getTime() - ageDays * DAY)
  utimesSync(dir, at, at)
  return dir
}

describe('archive', () => {
  test('stores the transcript compressed, then removes the Claude copy and the worktree project directory', async () => {
    const { dir, transcript } = project(7, 1)
    const done = await store().archive({
      issue: issueId(7),
      attempt: 1,
      account: null,
      sessions: [{ claudeSession: 's1', transcriptPath: transcript }],
    })
    expect(done).toEqual({ ok: true, value: { archived: 1 } })
    const archived = archivedTranscript(archive, { issue: 7, attempt: 1, claudeSession: 's1' })
    expect(zstdDecompressSync(readFileSync(archived)).toString('utf8')).toBe(line('hello'))
    const sub = join(archive, '7', '1', 's1', 'subagents', 'agent-a.jsonl.zst')
    expect(zstdDecompressSync(readFileSync(sub)).toString('utf8')).toBe(line('sub'))
    expect(existsSync(dir)).toBe(false)
  })

  test('a transcript outside the Claude projects directories is not touched', async () => {
    const outside = join(base, 'elsewhere.jsonl')
    writeFileSync(outside, line('mine'))
    const done = await store().archive({
      issue: issueId(7),
      attempt: 1,
      account: null,
      sessions: [{ claudeSession: 's1', transcriptPath: outside }],
    })
    expect(done).toEqual({ ok: true, value: { archived: 0 } })
    expect(existsSync(outside)).toBe(true)
  })

  test('the project directory of the attempt stays while a transcript in it was not archived', async () => {
    const { dir, transcript } = project(7, 1)
    writeFileSync(join(dir, 'other.jsonl'), line('not the lead'))
    await store().archive({
      issue: issueId(7),
      attempt: 1,
      account: null,
      sessions: [{ claudeSession: 's1', transcriptPath: transcript }],
    })
    expect(existsSync(join(dir, 'other.jsonl'))).toBe(true)
  })

  test('a project whose subagent transcripts are not archived yet (a crash mid-archive) is kept by tidy', async () => {
    const { dir } = project(9, 1)
    // the main transcript's copy is in place, the subagents' are not
    const attempt = join(archive, '9', '1')
    mkdirSync(attempt, { recursive: true })
    writeFileSync(join(attempt, 's1.jsonl.zst'), 'x')
    const done = await store().tidy()
    expect(done.ok && done.value?.projectsRemoved).toBe(0)
    expect(existsSync(join(dir, 's1', 'subagents', 'agent-a.jsonl'))).toBe(true)
  })

  test('a project holding subagent transcripts of a session whose own transcript is gone is kept until they are archived', async () => {
    const dir = join(projects, '-work-repo--claude-worktrees-factory-10-1')
    mkdirSync(join(dir, 's2', 'subagents'), { recursive: true })
    writeFileSync(join(dir, 's2', 'subagents', 'agent-b.jsonl'), line('sub'))
    mkdirSync(join(archive, '10', '1'), { recursive: true })
    const done = await store().tidy()
    expect(done.ok && done.value?.projectsRemoved).toBe(0)
    expect(existsSync(join(dir, 's2', 'subagents', 'agent-b.jsonl'))).toBe(true)
  })

  test('a project that cannot be read whole is kept, and the projects after it are still looked at', async () => {
    const unreadable = project(11, 1)
    const readable = project(12, 1)
    archivedDir(11, 1, 1)
    archivedDir(12, 1, 1)
    const hidden = join(unreadable.dir, 's1', 'subagents')
    chmodSync(hidden, 0o000)
    try {
      const done = await store().tidy()
      // running as root reads it anyway: then there is nothing to keep
      if (process.getuid?.() === 0) return
      expect(done.ok && done.value?.projectsRemoved).toBe(1)
      expect(existsSync(unreadable.dir)).toBe(true)
      expect(existsSync(readable.dir)).toBe(false)
    } finally {
      chmodSync(hidden, 0o755)
    }
  })

  test('the path a reader gets is the archive copy once the Claude copy is gone', async () => {
    const { transcript } = project(7, 1)
    expect(transcriptPathNow(archive, { issue: 7, attempt: 1, path: transcript })).toBe(transcript)
    await store().archive({
      issue: issueId(7),
      attempt: 1,
      account: null,
      sessions: [{ claudeSession: 's1', transcriptPath: transcript }],
    })
    const now = await store().resolve({ issue: issueId(7), attempt: 1, path: transcript })
    expect(now).toBe(archivedTranscript(archive, { issue: 7, attempt: 1, claudeSession: 's1' }))
    expect(transcriptPathNow(archive, { issue: 7, attempt: 1, path: transcript })).toBe(now)
  })

  test('the last words of an archived transcript read through the compression', async () => {
    const { transcript } = project(7, 1, 's1', line('first') + line('the last word'))
    await store().archive({
      issue: issueId(7),
      attempt: 1,
      account: null,
      sessions: [{ claudeSession: 's1', transcriptPath: transcript }],
    })
    const tails = fileTranscriptTails({ projectsDirs: async () => [projects], archiveDir: archive })
    const path = await store().resolve({ issue: issueId(7), attempt: 1, path: transcript })
    const words = await tails.lastWords(path, 1000)
    expect(words).toEqual({ ok: true, value: 'first\n\nthe last word' })
  })
})

describe('the last line of a transcript', () => {
  test('says when it was written and whether a call since the prompt has no result', async () => {
    const path = join(projects, 'p', 'open.jsonl')
    mkdirSync(join(projects, 'p'), { recursive: true })
    const at = (second: number) => `2026-01-01T00:00:0${second}.000Z`
    const row = (type: string, second: number, content: unknown) =>
      `${JSON.stringify({ type, timestamp: at(second), message: { content } })}\n`
    const use = (id: string) => [{ type: 'tool_use', id }]
    const result = (id: string) => [{ type: 'tool_result', tool_use_id: id }]
    const tails = fileTranscriptTails({ projectsDirs: async () => [projects] })
    // an earlier prompt's call that never ended is not one of this turn
    const before = row('assistant', 1, use('lost')) + row('user', 2, 'go on')
    writeFileSync(
      path,
      before + row('assistant', 3, use('a')) + row('assistant', 4, use('b')) + row('user', 5, result('b')),
    )
    expect(await tails.lastLine(path)).toEqual(ok({ at: new Date(at(5)), callOpen: true }))
    appendFileSync(path, row('user', 6, result('a')))
    expect(await tails.lastLine(path)).toEqual(ok({ at: new Date(at(6)), callOpen: false }))
  })
})

describe('the last write of a transcript', () => {
  test('is the newer of an OpenCode database and its write-ahead log, and null outside the roots', async () => {
    const dir = join(projects, 'oc')
    mkdirSync(dir, { recursive: true })
    const db = join(dir, 'ses_a.db')
    writeFileSync(db, '')
    const old = new Date('2026-01-01T00:00:00Z')
    const newer = new Date('2026-01-02T00:00:00Z')
    utimesSync(db, old, old)
    const tails = fileTranscriptTails({ projectsDirs: async () => [projects] })
    expect(await tails.lastWrite(db)).toEqual({ ok: true, value: old })
    writeFileSync(`${db}-wal`, '')
    utimesSync(`${db}-wal`, newer, newer)
    expect(await tails.lastWrite(db)).toEqual({ ok: true, value: newer })
    const outside = fileTranscriptTails({ projectsDirs: async () => [join(projects, 'elsewhere')] })
    expect(await outside.lastWrite(db)).toEqual({ ok: true, value: null })
    expect(await tails.lastWrite(join(dir, 'missing.db'))).toEqual({ ok: true, value: null })
  })
})

describe('tidy', () => {
  test('archiving an attempt touches only its own files: nothing expired, stale or finished of another goes', async () => {
    const expired = archivedDir(1, 1, 400)
    const other = archivedDir(2, 1, 1)
    writeFileSync(join(other, 's9.jsonl.zst.partial'), 'torn')
    const old = new Date(Date.now() - 3 * DAY)
    utimesSync(join(other, 's9.jsonl.zst.partial'), old, old)
    const finished = project(2, 1)
    const { transcript } = project(7, 1)
    await store().archive({
      issue: issueId(7),
      attempt: 1,
      account: null,
      sessions: [{ claudeSession: 's1', transcriptPath: transcript }],
    })
    expect(existsSync(expired)).toBe(true)
    expect(existsSync(join(other, 's9.jsonl.zst.partial'))).toBe(true)
    expect(existsSync(finished.dir)).toBe(true)
  })

  test('attempts archived longer ago than the retention are deleted, younger ones kept, 0 keeps all', async () => {
    archivedDir(1, 1, 100)
    archivedDir(1, 2, 10)
    archivedDir(2, 1, 400)
    const kept = await store(0).tidy()
    expect(kept.ok && kept.value?.expired).toBe(0)
    expect(existsSync(join(archive, '2', '1'))).toBe(true)

    const done = await store(90).tidy()
    expect(done.ok && done.value?.expired).toBe(2)
    expect(existsSync(join(archive, '1', '1'))).toBe(false)
    expect(existsSync(join(archive, '2'))).toBe(false)
    expect(existsSync(join(archive, '1', '2'))).toBe(true)
  })

  test('over the size bound the older attempts lose their subagents first, then the oldest goes whole', async () => {
    const old = packedArchive(1, 20)
    const recent = packedArchive(2, 6)
    mkdirSync(join(old, 'worktree'))
    // larger than every bound below: not counted, or it would cost every transcript
    writeFileSync(join(old, 'worktree', 'notes.md'), randomBytes(512 * 1024))
    utimesSync(old, new Date(NOW.getTime() - 20 * DAY), new Date(NOW.getTime() - 20 * DAY))
    const kib = 1024
    // the two attempts hold 256 KiB of transcripts; the old one's subagent files go first (80 days as counted)
    const first = await store(90, 210 * kib).tidy()
    expect(first.ok && first.value?.trimmed).toEqual({ attempts: 0, sessionDirs: 1, bytes: 64 * kib })
    expect(existsSync(join(old, 's1.jsonl.zst'))).toBe(true)
    expect(existsSync(join(old, 's1'))).toBe(false)
    // trimming left the attempt its age
    expect(statSync(old).mtime).toEqual(new Date(NOW.getTime() - 20 * DAY))

    // six days of subagent files count as 24: they go before the 20-day transcript
    const second = await store(90, 150 * kib).tidy()
    expect(second.ok && second.value?.trimmed).toEqual({ attempts: 0, sessionDirs: 1, bytes: 64 * kib })
    expect(existsSync(join(old, 's1.jsonl.zst'))).toBe(true)
    expect(existsSync(join(recent, 's1'))).toBe(false)

    // then the old transcript; the worktree's untracked files are not the bound's to take
    const third = await store(90, 80 * kib).tidy()
    expect(third.ok && third.value?.trimmed).toEqual({ attempts: 1, sessionDirs: 0, bytes: 64 * kib })
    expect(existsSync(join(old, 's1.jsonl.zst'))).toBe(false)
    expect(statSync(join(old, 'worktree', 'notes.md')).size).toBe(512 * 1024)
    expect(existsSync(join(recent, 's1.jsonl.zst'))).toBe(true)
  })

  test('a day-old .partial goes with no size bound set, keeps the attempt its age; a young one and a kept one stay', async () => {
    const dir = archivedDir(5, 1, 30)
    mkdirSync(join(dir, 'worktree'), { recursive: true })
    writeFileSync(join(dir, 'worktree', 'download.partial'), 'half')
    writeFileSync(join(dir, 's9.jsonl.zst.partial'), 'torn')
    writeFileSync(join(dir, 's8.jsonl.zst.partial'), 'being written')
    const old = new Date(Date.now() - 3 * DAY)
    utimesSync(join(dir, 'worktree', 'download.partial'), old, old)
    utimesSync(join(dir, 's9.jsonl.zst.partial'), old, old)
    const age = new Date(NOW.getTime() - 30 * DAY)
    utimesSync(dir, age, age)
    await store(90, 0).tidy()
    expect(existsSync(join(dir, 'worktree', 'download.partial'))).toBe(true)
    expect(existsSync(join(dir, 's8.jsonl.zst.partial'))).toBe(true)
    expect(existsSync(join(dir, 's9.jsonl.zst.partial'))).toBe(false)
    expect(statSync(dir).mtime).toEqual(age)
  })

  test('an attempt that cannot be read does not stop the ones after it', async () => {
    const stuck = archivedDir(5, 1, 30)
    const next = archivedDir(6, 1, 30)
    writeFileSync(join(next, 's9.jsonl.zst.partial'), 'torn')
    const old = new Date(Date.now() - 3 * DAY)
    utimesSync(join(next, 's9.jsonl.zst.partial'), old, old)
    chmodSync(join(stuck, 's1'), 0o000)
    try {
      const done = await store().tidy()
      expect(done.ok).toBe(true)
      expect(existsSync(join(next, 's9.jsonl.zst.partial'))).toBe(false)
    } finally {
      chmodSync(join(stuck, 's1'), 0o755)
    }
  })

  test('the project directory of a finished worktree goes once its transcripts are archived; others stay', async () => {
    const archivedAttempt = project(5, 1)
    const unarchived = project(6, 1)
    const live = join(projects, '-work-repo')
    mkdirSync(live)
    // a worktree a repo's wtp config placed beside the repos, not under .claude/worktrees
    const placed = join(projects, '-work-worktrees-some-repo-factory-5-1')
    mkdirSync(placed)
    writeFileSync(join(placed, 's1.jsonl'), line('hello'))
    archivedDir(5, 1, 1)
    const done = await store().tidy()
    expect(done.ok && done.value?.projectsRemoved).toBe(2)
    expect(existsSync(archivedAttempt.dir)).toBe(false)
    expect(existsSync(placed)).toBe(false)
    expect(existsSync(unarchived.dir)).toBe(true)
    expect(existsSync(live)).toBe(true)
  })
})
