import { mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RetroModel } from '@software-factory/contract'

// What the owner typed in his own sittings (planning, design): read from this host's Claude Code session files, never
// from another machine. Session text is untrusted data: it is filtered and copied, never evaluated, and no model is called.

export interface SittingsFile {
  project: string
  file: string
}

const MESSAGE_CHARS = 800
const BEFORE_CHARS = 200

type Checkout = RetroModel['checkouts'][number]
type Json = Record<string, unknown>
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

interface Message {
  at: string
  session: string
  text: string
  before: string
}

const parsed = (line: string): Json | null => {
  try {
    const value: unknown = JSON.parse(line)
    return isObject(value) ? value : null
  } catch {
    return null
  }
}

const textOf = (record: Json): string => {
  const content = isObject(record.message) ? record.message.content : undefined
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .flatMap((block) =>
      isObject(block) && block.type === 'text' && typeof block.text === 'string' ? [block.text] : [],
    )
    .join('\n')
}

const oneLine = (text: string): string => text.replaceAll(/\s+/g, ' ').trim()

/** The checkout the directory is or lies in, the longest one; none for a worktree, which is a lead's place. */
const checkoutOf = (checkouts: readonly Checkout[], cwd: string): Checkout | undefined => {
  const checkout = checkouts
    .filter((c) => cwd === c.repo || cwd.startsWith(`${c.repo}/`))
    .toSorted((a, b) => b.repo.length - a.repo.length)[0]
  // below the checkout only: a checkout that itself lies under a `worktrees` folder still counts
  return checkout && !cwd.slice(checkout.repo.length).split('/').includes('worktrees') ? checkout : undefined
}

const entries = (dir: string): string[] => {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

/** Every session file changed since `from`, once: several accounts' `projects` folders are links to one. */
const sessionFiles = (home: string, from: number): string[] => {
  const files = new Set<string>()
  const roots = new Set<string>()
  for (const account of entries(home).filter((name) => name.startsWith('.claude'))) {
    try {
      roots.add(realpathSync(join(home, account, 'projects')))
    } catch {
      // an account folder with no sessions
    }
  }
  for (const root of roots)
    for (const folder of entries(root))
      for (const name of entries(join(root, folder))) {
        if (!name.endsWith('.jsonl')) continue
        try {
          const path = realpathSync(join(root, folder, name))
          if (statSync(path).mtimeMs >= from) files.add(path)
        } catch {
          // removed while being listed
        }
      }
  return [...files].toSorted()
}

/**
 * Writes `sittings-<project>.txt` under `digestDir` for every checkout he typed in during the window: the messages
 * whose record says a human typed them, each with the end of the assistant text before it.
 */
export function writeSittings(options: {
  home: string
  checkouts: readonly Checkout[]
  window: RetroModel['window']
  digestDir: string
}): SittingsFile[] {
  const { home, checkouts, digestDir } = options
  const from = Date.parse(options.window.from)
  const to = Date.parse(options.window.to)
  const fileOf = (project: string) => join(digestDir, `sittings-${project.replaceAll('/', '_')}.txt`)
  mkdirSync(digestDir, { recursive: true })
  for (const c of checkouts) rmSync(fileOf(c.name), { force: true })
  if (checkouts.length === 0) return []

  const projects = new Map<string, Message[]>()
  // a forked or resumed session copies its history: a record counts once
  const seen = new Set<string>()
  for (const path of sessionFiles(home, from)) {
    let lines: string[]
    try {
      lines = readFileSync(path, 'utf8').split('\n')
    } catch {
      continue
    }
    // parsed only when a kept message needs it: most of a session file is the assistant's
    let assistant = ''
    for (const line of lines) {
      if (line.includes('"type":"assistant"') && line.includes('"type":"text"')) {
        if (!line.includes('"isSidechain":true')) assistant = line
        continue
      }
      if (!line.includes('"origin"')) continue
      const record = parsed(line)
      if (record?.type !== 'user' || record.isMeta || record.isSidechain) continue
      if (!isObject(record.origin) || record.origin.kind !== 'human') continue
      const { cwd, timestamp, uuid, sessionId } = record
      if (typeof cwd !== 'string' || typeof timestamp !== 'string') continue
      const at = Date.parse(timestamp)
      const checkout = checkoutOf(checkouts, cwd)
      if (!checkout || !(at >= from && at <= to)) continue
      const text = oneLine(textOf(record)).slice(0, MESSAGE_CHARS)
      if (!text) continue
      if (typeof uuid === 'string') {
        if (seen.has(uuid)) continue
        seen.add(uuid)
      }
      const before = parsed(assistant)
      const messages = projects.get(checkout.name) ?? []
      messages.push({
        at: timestamp,
        session: typeof sessionId === 'string' ? sessionId : path,
        text,
        before: before ? oneLine(textOf(before)).slice(-BEFORE_CHARS) : '',
      })
      projects.set(checkout.name, messages)
    }
  }

  return [...projects.keys()].toSorted().map((project) => {
    const file = fileOf(project)
    const messages = (projects.get(project) ?? []).toSorted((a, b) => a.at.localeCompare(b.at))
    writeFileSync(
      file,
      messages.map((m) => `${m.at} session ${m.session}\n  before: ${m.before}\n  typed: ${m.text}\n`).join(''),
    )
    return { project, file }
  })
}
