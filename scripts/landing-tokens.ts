#!/usr/bin/env bun
/**
 * How many of a lead's tokens come after its first `factory land`, per first seat. Reads the archive of finished attempts'
 * transcripts (`FACTORY_ARCHIVE_DIR`) and asks `factory issue show` whether the Issue closed done. No model call:
 * transcript text is untrusted data, parsed and counted, never evaluated.
 *
 * `bun scripts/landing-tokens.ts --days 7`
 *
 * A session is one attempt's main transcripts (subagents' own files are not counted); it counts when it ran
 * `factory land`, started inside the window and its Issue closed done. Tokens are every input, cache and output token of
 * its model calls; "from land" is the call that issued the first `factory land` and every later one.
 */
import { readdir } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { zstdDecompressSync } from 'node:zlib'

export const SEATS = ['light', 'lead row', 'strong row'] as const
export type SeatName = (typeof SEATS)[number]

/** The tier of the model that made a session's first call; null for a model that is none of the three Claude rows. */
const seatOfModel = (model: string): SeatName | null => {
  if (model.includes('haiku')) return 'light'
  if (model.includes('sonnet')) return 'lead row'
  if (model.includes('opus')) return 'strong row'
  return null
}

export interface Session {
  startedAt: number
  seat: SeatName | null
  calls: number
  tokens: number
  /** tokens of the call that ran the first `factory land` and of every later one; null when none ran */
  fromLand: number | null
}

type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

const QUOTED = /'[^']*'|"(?:\\.|[^"\\])*"/g
const SHELL_SCRIPT = /\b(?:ba|z)?sh\s+-l?c\s+('[^']*'|"(?:\\.|[^"\\])*")/g
const LAND_COMMAND =
  /(?:^|[\n;&|(]|\s--\s|\b(?:then|do|else|if|time)\s)\s*(?:[A-Za-z_]\w*=\S*\s+)*factory\s+land(?![\w-])(?![^\n;&|]*--help)/

/**
 * Whether a shell command runs `factory land`: named in a command's place, not inside a quoted string. The script of
 * `sh -c '…'` (`bash`, `zsh`) is a command, not a string.
 */
export const runsLand = (command: string): boolean =>
  LAND_COMMAND.test(
    command
      // a quote inside a single-quoted script (`'\\''`) closes and opens it again
      .replaceAll("'\\''", '')
      .replace(SHELL_SCRIPT, (_, script: string) => `;${script.slice(1, -1)}`)
      .replace(QUOTED, "''"),
  )

interface Call {
  at: number
  model: string
  tokens: number
}

const tokensOf = (usage: Json): number =>
  num(usage.input_tokens) +
  num(usage.cache_creation_input_tokens) +
  num(usage.cache_read_input_tokens) +
  num(usage.output_tokens)

/**
 * One attempt's session from its transcripts (several after a restart). A model call is written once per content block,
 * so it counts by its message id. A command a REPL script ran arrives as a `repl_` Bash record of no call of its own: it
 * belongs to the latest REPL call whose code names `factory land`, else to the latest call.
 */
export function sessionOf(transcripts: readonly string[]): Session | null {
  const records: { at: number; message: Json }[] = []
  for (const raw of transcripts) {
    for (const line of raw.split('\n')) {
      if (!line.startsWith('{')) continue
      let record: unknown
      try {
        record = JSON.parse(line)
      } catch {
        continue
      }
      if (!isObject(record) || record.isSidechain || record.type !== 'assistant' || !isObject(record.message)) continue
      const at = Date.parse(str(record.timestamp))
      if (!Number.isNaN(at)) records.push({ at, message: record.message })
    }
  }
  records.sort((a, b) => a.at - b.at)

  const calls = new Map<string, Call>()
  let latest: string | null = null
  let scripted: string | null = null
  let landed: string | null = null
  for (const { at, message } of records) {
    const id = str(message.id)
    const model = str(message.model)
    const real = id !== '' && model !== '<synthetic>' && isObject(message.usage)
    if (real && isObject(message.usage)) {
      const call = calls.get(id) ?? { at, model, tokens: 0 }
      call.tokens = Math.max(call.tokens, tokensOf(message.usage))
      calls.set(id, call)
      latest = id
    }
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (!isObject(block) || block.type !== 'tool_use' || !isObject(block.input)) continue
      if (block.name === 'REPL' && real && str(block.input.code).includes('factory land')) scripted = id
      if (block.name !== 'Bash' || landed !== null || !runsLand(str(block.input.command))) continue
      landed = str(block.id).startsWith('repl_') ? (scripted ?? latest) : latest
    }
  }

  const ordered = [...calls.entries()]
  const first = ordered[0]
  if (!first) return null
  const from = ordered.findIndex(([id]) => id === landed)
  const sum = (list: typeof ordered): number => list.reduce((total, [, call]) => total + call.tokens, 0)
  return {
    startedAt: first[1].at,
    seat: seatOfModel(first[1].model),
    calls: ordered.length,
    tokens: sum(ordered),
    fromLand: from < 0 ? null : sum(ordered.slice(from)),
  }
}

export interface SeatRow {
  seat: SeatName
  sessions: number
  calls: number
  tokens: number
  fromLand: number
}

export interface LandingReport {
  rows: SeatRow[]
  /** sessions started inside the window that are not in a row, by why */
  left: { neverLanded: number; notDone: number; otherSeat: number; unknownIssue: number; unreadable: number }
}

export interface LandingInput {
  archiveDir: string
  days: number
  now: Date
  /** whether the Issue closed done; null when it cannot be read */
  closedDone: (issue: number) => Promise<boolean | null>
}

const numbered = async (dir: string): Promise<number[]> =>
  (await readdir(dir).catch(() => [] as string[]))
    .filter((name) => /^\d+$/.test(name))
    .map(Number)
    .sort((a, b) => a - b)

/** The attempt's main transcripts, decompressed; an OpenCode export among them holds no record this reads. */
async function transcriptsOf(dir: string): Promise<string[]> {
  const names = (await readdir(dir)).filter((name) => name.endsWith('.jsonl.zst')).sort()
  return names.map((name) => zstdDecompressSync(readFileSync(join(dir, name))).toString('utf8'))
}

const LOOKUPS = 8

export async function landingTokens(input: LandingInput): Promise<LandingReport> {
  const since = input.now.getTime() - input.days * 86_400_000
  const rows: SeatRow[] = SEATS.map((seat) => ({ seat, sessions: 0, calls: 0, tokens: 0, fromLand: 0 }))
  const left: LandingReport['left'] = { neverLanded: 0, notDone: 0, otherSeat: 0, unknownIssue: 0, unreadable: 0 }
  const issues = await numbered(input.archiveDir)

  const readIssue = async (issue: number): Promise<void> => {
    const issueDir = join(input.archiveDir, String(issue))
    const attempts = await numbered(issueDir)
    // the Issue's first seat is its earliest archived session's, which may lie before the window
    let first: SeatName | null | undefined
    const inWindow: Session[] = []
    for (const attempt of attempts) {
      let session: Session | null
      try {
        session = sessionOf(await transcriptsOf(join(issueDir, String(attempt))))
      } catch {
        left.unreadable++
        continue
      }
      if (!session) continue
      if (first === undefined) first = session.seat
      if (session.startedAt >= since) inWindow.push(session)
    }
    const landed = inWindow.filter((s) => s.fromLand !== null)
    left.neverLanded += inWindow.length - landed.length
    if (landed.length === 0) return
    const done = await input.closedDone(issue)
    if (done === null) left.unknownIssue += landed.length
    else if (!done) left.notDone += landed.length
    else {
      const row = rows.find((r) => r.seat === first)
      if (!row) left.otherSeat += landed.length
      else {
        for (const session of landed) {
          row.sessions++
          row.calls += session.calls
          row.tokens += session.tokens
          row.fromLand += session.fromLand ?? 0
        }
      }
    }
  }

  let next = 0
  const worker = async (): Promise<void> => {
    for (let issue = issues[next++]; issue !== undefined; issue = issues[next++]) await readIssue(issue)
  }
  await Promise.all(Array.from({ length: LOOKUPS }, worker))
  return { rows, left }
}

const share = (row: SeatRow): string => (row.tokens === 0 ? '-' : `${Math.round((100 * row.fromLand) / row.tokens)} %`)

export function renderReport(report: LandingReport, days: number): string {
  const lines = [
    `Leads started in the last ${days} days that ran \`factory land\` and whose Issue closed done (main session tokens).`,
    '',
    '| First seat | Sessions | Tokens | Calls | Tokens per call | Share from first `factory land` |',
    '|-|-|-|-|-|-|',
    ...report.rows.map(
      (r) =>
        `| ${r.seat} | ${r.sessions} | ${r.tokens} | ${r.calls} | ${r.calls === 0 ? '-' : Math.round(r.tokens / r.calls)} | ${share(r)} |`,
    ),
    '',
    `Left out: ${report.left.neverLanded} never landed, ${report.left.notDone} Issue not closed done, ${report.left.otherSeat} other seat, ` +
      `${report.left.unknownIssue} Issue unreadable, ${report.left.unreadable} transcript unreadable.`,
  ]
  return lines.join('\n')
}

const CLI_TIMEOUT_MS = 60_000

/** `factory issue show`: closed with the outcome done. */
async function closedDoneByCli(issue: number): Promise<boolean | null> {
  const run = Bun.spawn(['factory', 'issue', 'show', String(issue), '--format', 'json'], {
    stdout: 'pipe',
    stderr: 'ignore',
    timeout: CLI_TIMEOUT_MS,
  })
  const out = await new Response(run.stdout).text()
  if ((await run.exited) !== 0) return null
  try {
    const shown: unknown = JSON.parse(out)
    return isObject(shown) ? shown.state === 'closed' && shown.outcome === 'done' : null
  } catch {
    return null
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { days: { type: 'string', default: '7' } } })
  const days = Number(values.days)
  if (!(days > 0)) {
    console.error('usage: bun scripts/landing-tokens.ts --days <n>, a number above 0')
    process.exit(2)
  }
  const archiveDir = process.env.FACTORY_ARCHIVE_DIR ?? join(homedir(), '.local/share/factory/archive')
  const report = await landingTokens({ archiveDir, days, now: new Date(), closedDone: closedDoneByCli })
  console.log(renderReport(report, days))
  // every lookup failed: the table is empty because the server did not answer, not because nothing landed
  if (report.rows.every((r) => r.sessions === 0) && report.left.unknownIssue > 0) process.exit(1)
}
