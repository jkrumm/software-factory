import { createReadStream } from 'node:fs'
import { open, realpath, rm, stat } from 'node:fs/promises'
import { basename, join, sep } from 'node:path'
import { createZstdDecompress } from 'node:zlib'
import type { TranscriptApiError, TranscriptTails, Transcripts } from '../../domains/leads/ports.ts'
import { issueNumber } from '../../kernel/ids.ts'
import { err, ok, portError } from '../../kernel/result.ts'
import {
  ARCHIVE_SUFFIX,
  archivedTranscript,
  attemptArchiveDir,
  type ArchiveTidy,
  OPENCODE_DB_SUFFIX,
  transcriptPathNow,
} from '../../kernel/transcript-archive.ts'
import {
  archivedAttempts,
  compressFile,
  compressTree,
  emptyReport,
  expire,
  removeFinishedProjects,
  removeStalePartials,
  trimArchive,
} from './archive-files.ts'
import { exportOpenCode } from './opencode-export.ts'

/** One line for every pass, also one that changed nothing: what it took, and what it deleted (which is gone). */
function logTidy({ expired, trimmed, projectsRemoved }: ArchiveTidy, ms: number): void {
  console.log(
    `transcript archive: pass took ${ms} ms; ${expired} attempt(s) expired; over the size bound the transcripts of ${trimmed.attempts} attempt(s) and ${trimmed.sessionDirs} session dir(s) removed (${trimmed.bytes} bytes); ${projectsRemoved} project dir(s) removed`,
  )
}

/**
 * Archives an attempt's transcripts to `<archiveDir>/<issue number>/<attempt>/<claude session>.jsonl.zst`, with the
 * subagents' directory beside it, each file compressed too. Claude Code deletes its own after 30 days, and the copy is the
 * only one kept: a source goes once its archive copy reads back equal, and the Claude project directory of a finished
 * factory worktree goes with its last transcript. The path a session reported is its own word: a file counts only if it
 * really lies under an account's Claude projects directory. The format is Claude Code's; the factory stores and links,
 * never parses.
 *
 * An OpenCode lead reports its session database instead (under its program's directory): its messages are exported beside
 * the others (`opencode-export.ts`) and the database stays. One that cannot be exported is logged and holds back nothing.
 */
export function fileTranscripts(options: {
  archiveDir: string
  projectsDirs: () => Promise<string[]>
  /** attempts archived longer ago than this many days are deleted; 0 keeps them */
  retentionDays: number
  /** the oldest archived transcripts are deleted while they take more disk than this; absent or 0 sets no bound */
  maxBytes?: number
  now?: () => Date
}): Transcripts {
  const now = options.now ?? (() => new Date())
  const rootsOf = options.projectsDirs
  let tidying: Promise<ArchiveTidy> | null = null

  async function tidy(): Promise<ArchiveTidy> {
    const started = performance.now()
    const report = emptyReport()
    const found = await archivedAttempts(options.archiveDir)
    const { expired, kept } = await expire({
      archiveDir: options.archiveDir,
      days: options.retentionDays,
      now: now(),
      attempts: found,
    })
    report.expired = expired
    for (const [issue, attempt] of kept) {
      // one attempt that cannot be read does not hold back the rest, nor the removal of finished projects
      try {
        await removeStalePartials(options.archiveDir, issue, attempt)
      } catch (cause) {
        console.error(`transcript archive: attempt ${issue}/${attempt} partial files not removed: ${String(cause)}`)
      }
    }
    report.projectsRemoved = await removeFinishedProjects({
      projectRoots: await rootsOf(),
      archiveDir: options.archiveDir,
      attempts: kept,
    })
    // after the projects: one whose copy the bound has taken could never be told archived again
    report.trimmed = (
      await trimArchive({ archiveDir: options.archiveDir, maxBytes: options.maxBytes ?? 0, now: now(), attempts: kept })
    ).trimmed
    logTidy(report, Math.round(performance.now() - started))
    return report
  }

  return {
    async archive({ issue, attempt, sessions }) {
      try {
        const roots = await Promise.all((await rootsOf()).map((dir) => realpath(dir).catch(() => undefined)))
        const number = issueNumber(issue)
        const dir = attemptArchiveDir(options.archiveDir, number, attempt)
        let archived = 0
        for (const session of sessions) {
          const from = await realpath(session.transcriptPath).catch(() => undefined)
          if (
            !from ||
            !(await stat(from).then(
              (s) => s.isFile(),
              () => false,
            ))
          )
            continue
          if (!roots.some((root) => root && from.startsWith(`${root}${sep}`))) {
            // a launcher that keeps its databases elsewhere (`OC_LEAD_DB_DIR`) would otherwise archive nothing, silently
            if (from.endsWith(OPENCODE_DB_SUFFIX))
              console.error(`transcript archive: ${from} not exported: outside the programs' directories`)
            continue
          }
          const to = archivedTranscript(options.archiveDir, {
            issue: number,
            attempt,
            claudeSession: session.claudeSession,
          })
          if (from.endsWith(OPENCODE_DB_SUFFIX)) {
            try {
              await exportOpenCode(from, to)
              archived++
            } catch (cause) {
              console.error(`transcript archive: ${from} not exported: ${String(cause)}`)
            }
            continue
          }
          await compressFile(from, to)
          const subagents = from.replace(/\.jsonl$/, '')
          const hasSubagents = await stat(subagents).then(
            (s) => s.isDirectory(),
            () => false,
          )
          if (hasSubagents) await compressTree(subagents, join(dir, basename(subagents)))
          // Both copies read back equal: the source is the only thing left that is twice there.
          await rm(from, { force: true })
          if (hasSubagents) await rm(subagents, { recursive: true, force: true })
          archived++
        }
        await removeFinishedProjects({
          projectRoots: await rootsOf(),
          archiveDir: options.archiveDir,
          attempts: [[number, attempt]],
          only: { issue: number, attempt },
        })
        return ok({ archived })
      } catch (cause) {
        return err(portError('gone', `transcripts of ${issue} attempt ${attempt}: ${String(cause)}`))
      }
    },

    async resolve({ issue, attempt, path }) {
      return transcriptPathNow(options.archiveDir, { issue: issueNumber(issue), attempt, path })
    },

    async tidy() {
      // One pass at a time: a second asker (the tick, during a pass longer than its hour) finds nothing left for it.
      if (tidying) return ok(null)
      tidying = tidy()
      try {
        return ok(await tidying)
      } catch (cause) {
        return err(portError('gone', `transcript archive tidy: ${String(cause)}`))
      } finally {
        tidying = null
      }
    },
  }
}

/** How much of the end of a transcript is read: a turn's last lines, never the file. */
const TAIL_BYTES = 128 * 1024

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)

/** The assistant text of a transcript line: the first text block of its message. */
function messageText(entry: Record<string, unknown>): string {
  const message = entry.message as { content?: unknown } | undefined
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const block = content.find((b) => typeof b === 'object' && b !== null && (b as { type?: unknown }).type === 'text')
  return text((block as { text?: unknown } | undefined)?.text) ?? ''
}

const blocks = (entry: Record<string, unknown>): { type?: unknown; id?: unknown; tool_use_id?: unknown }[] => {
  const content = (entry.message as { content?: unknown } | undefined)?.content
  return Array.isArray(content) ? content.filter((block) => typeof block === 'object' && block !== null) : []
}

/**
 * Whether a tool call since the last prompt has no result, from lines newest first. Claude Code writes one line per block,
 * so parallel calls and their results interleave: every line back to the prompt is looked at.
 */
function callOpen(entries: readonly Record<string, unknown>[]): boolean {
  const answered = new Set<unknown>()
  for (const entry of entries) {
    if (entry.isSidechain === true || entry.isMeta === true) continue
    const own = blocks(entry)
    if (entry.type === 'assistant') {
      if (own.some((block) => block.type === 'tool_use' && !answered.has(block.id))) return true
      continue
    }
    const results = own.filter((block) => block.type === 'tool_result')
    if (results.length === 0) return false
    for (const result of results) answered.add(result.tool_use_id)
  }
  return false
}

/**
 * The last conversation line of a transcript (`assistant` or `user`; bookkeeping lines are skipped), read from the end, if
 * Claude Code wrote it as an API error (`isApiErrorMessage`, with its `apiErrorStatus` and `error` type). The format is
 * Claude Code's and not a contract: a line that does not read is no error, and an unreadable file says nothing. The path is
 * the session's own word, so it must lie under an account's Claude projects directory.
 */
export function fileTranscriptTails(options: {
  projectsDirs: () => Promise<string[]>
  /** the archive: an archived (compressed) transcript lies under it */
  archiveDir?: string
}): TranscriptTails {
  /** The last `TAIL_BYTES` of a plain file; `cut` when the file is longer. */
  async function plainTail(from: string, size: number): Promise<{ raw: string; cut: boolean }> {
    const start = Math.max(0, size - TAIL_BYTES)
    const handle = await open(from, 'r')
    try {
      const buffer = Buffer.alloc(size - start)
      await handle.read(buffer, 0, buffer.length, start)
      return { raw: buffer.toString('utf8'), cut: start > 0 }
    } finally {
      await handle.close()
    }
  }

  /** The last `TAIL_BYTES` of an archived file, read through the decompressor: the file is never held whole. */
  async function archivedTail(from: string): Promise<{ raw: string; cut: boolean }> {
    let last: Buffer = Buffer.alloc(0)
    let cut = false
    for await (const chunk of createReadStream(from).pipe(createZstdDecompress())) {
      last = Buffer.concat([last, chunk as Buffer])
      if (last.length > TAIL_BYTES) {
        last = last.subarray(last.length - TAIL_BYTES)
        cut = true
      }
    }
    return { raw: last.toString('utf8'), cut }
  }

  /** The file the path names, when it lies under a transcript root; null otherwise. */
  async function rooted(path: string): Promise<string | null> {
    const from = await realpath(path).catch(() => undefined)
    if (!from) return null
    const dirs = [...(await options.projectsDirs()), ...(options.archiveDir ? [options.archiveDir] : [])]
    const roots = await Promise.all(dirs.map((dir) => realpath(dir).catch(() => undefined)))
    return roots.some((root) => root && from.startsWith(`${root}${sep}`)) ? from : null
  }

  /** The conversation lines of the transcript's end, newest first; null when the path is not a transcript under a root. */
  async function tail(path: string): Promise<Record<string, unknown>[] | null> {
    const from = await rooted(path)
    // a database has no lines to read
    if (!from || from.endsWith(OPENCODE_DB_SUFFIX)) return null
    const info = await stat(from)
    if (!info.isFile()) return null
    const { raw, cut } = from.endsWith(ARCHIVE_SUFFIX) ? await archivedTail(from) : await plainTail(from, info.size)
    const lines = raw.split('\n')
    // A cut start is a torn first line.
    if (cut) lines.shift()
    const entries: Record<string, unknown>[] = []
    for (const line of lines.toReversed()) {
      if (!line.trim()) continue
      try {
        const entry = JSON.parse(line) as Record<string, unknown>
        if (entry.type === 'assistant' || entry.type === 'user') entries.push(entry)
      } catch {
        // a line that does not read is skipped
      }
    }
    return entries
  }

  return {
    async lastLine(path) {
      try {
        const entries = (await tail(path)) ?? []
        const written = entries.flatMap((entry) => {
          const at = Date.parse(text(entry.timestamp) ?? '')
          return Number.isNaN(at) ? [] : [at]
        })
        if (written.length === 0) return ok(null)
        return ok({ at: new Date(Math.max(...written)), callOpen: callOpen(entries) })
      } catch (cause) {
        return err(portError('gone', `transcript tail of ${path}: ${String(cause)}`))
      }
    },

    async lastWrite(path) {
      try {
        const from = await rooted(path)
        if (!from) return ok(null)
        const written = [(await stat(from)).mtime]
        // an open database writes its log, and the file itself only at a checkpoint
        if (from.endsWith(OPENCODE_DB_SUFFIX)) {
          const log = await stat(`${from}-wal`).catch(() => null)
          if (log) written.push(log.mtime)
        }
        return ok(new Date(Math.max(...written.map((at) => at.getTime()))))
      } catch (cause) {
        return err(portError('gone', `transcript time of ${path}: ${String(cause)}`))
      }
    },

    async lastWords(path, max) {
      try {
        const entries = await tail(path)
        if (!entries) return ok(null)
        const said: string[] = []
        let length = 0
        for (const entry of entries) {
          if (entry.type !== 'assistant' || entry.isApiErrorMessage === true) continue
          const words = messageText(entry).trim()
          if (!words) continue
          said.unshift(words)
          length += words.length
          if (length >= max) break
        }
        const joined = said.join('\n\n')
        return ok(joined ? joined.slice(-max) : null)
      } catch (cause) {
        return err(portError('gone', `transcript tail of ${path}: ${String(cause)}`))
      }
    },

    async contextTokens(path) {
      try {
        for (const entry of (await tail(path)) ?? []) {
          // a subagent's call is not the session's context, and an API error line made no call
          if (entry.type !== 'assistant' || entry.isSidechain === true || entry.isApiErrorMessage === true) continue
          const usage = (entry.message as { usage?: Record<string, unknown> } | undefined)?.usage
          if (!usage) continue
          const count = (name: string) => (typeof usage[name] === 'number' ? usage[name] : 0)
          const total = count('input_tokens') + count('cache_read_input_tokens') + count('cache_creation_input_tokens')
          if (total > 0) return ok(total)
        }
        return ok(null)
      } catch (cause) {
        return err(portError('gone', `transcript tail of ${path}: ${String(cause)}`))
      }
    },
    async apiError(path) {
      try {
        const entries = await tail(path)
        if (!entries) return ok(null)
        for (const entry of entries) {
          if (entry.isApiErrorMessage !== true) return ok(null)
          const at = new Date(text(entry.timestamp) ?? '')
          if (Number.isNaN(at.getTime())) return ok(null)
          return ok<TranscriptApiError>({
            at,
            error: text(entry.error),
            status: typeof entry.apiErrorStatus === 'number' ? entry.apiErrorStatus : null,
            text: messageText(entry).slice(0, 400),
          })
        }
        return ok(null)
      } catch (cause) {
        return err(portError('gone', `transcript tail of ${path}: ${String(cause)}`))
      }
    },
  }
}
