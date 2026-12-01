import { readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import * as z from 'zod'

/** The login a Claude Code config directory holds: the account a session started there is stamped with. */
const ClaudeJson = z.object({
  oauthAccount: z.object({ accountUuid: z.string(), organizationUuid: z.string().optional() }).loose(),
})

export interface SessionOwner {
  accountUuid: string
  organizationUuid: string | undefined
}

/**
 * Who is logged in under a config directory (`<dir>/.claude.json`; the default account's file is `~/.claude.json`), or null
 * when the file is missing, unreadable or holds no login.
 */
export async function loginOf(file: string): Promise<SessionOwner | null> {
  try {
    const { oauthAccount } = ClaudeJson.parse(JSON.parse(await readFile(file, 'utf8')))
    return { accountUuid: oauthAccount.accountUuid, organizationUuid: oauthAccount.organizationUuid }
  } catch {
    return null
  }
}

/**
 * **A session that moved to another account resumes there without Claude Code's account dialog.** Claude Code stamps a
 * transcript with a `session-owner` record (the login that started it) and, resumed under another login, stops at "This session
 * belongs to another account" with nothing sent: a lead moved off a spent account sat there, idle, until the steward found it.
 * The accounts share one `projects/` directory, so the move needs no copy, only the stamp: every owner record that names
 * another login is rewritten to `owner`. Returns whether a file changed. A transcript that is not found is left alone (the
 * resume then starts a session, or stops, as it would have).
 */
export async function adoptSession(input: {
  session: string
  projectsDirs: readonly string[]
  owner: SessionOwner
}): Promise<boolean> {
  const { session, projectsDirs, owner } = input
  let changed = false
  for (const root of projectsDirs) {
    let folders: string[]
    try {
      folders = await readdir(root)
    } catch {
      continue
    }
    for (const folder of folders) {
      const path = join(root, folder, `${session}.jsonl`)
      let text: string
      try {
        text = await readFile(path, 'utf8')
      } catch {
        continue
      }
      const rewritten = restamp(text, owner)
      if (rewritten === text) continue
      const temp = `${path}.owner-${process.pid}`
      await writeFile(temp, rewritten, { mode: 0o600 })
      await rename(temp, path)
      changed = true
    }
  }
  return changed
}

/** The transcript with each `session-owner` record that names another login naming `owner`. */
export function restamp(text: string, owner: SessionOwner): string {
  return text
    .split('\n')
    .map((line) => {
      if (!line.includes('"session-owner"')) return line
      try {
        const record: unknown = JSON.parse(line)
        if (typeof record !== 'object' || record === null || Array.isArray(record)) return line
        const row = record as Record<string, unknown>
        if (row.type !== 'session-owner' || row.accountUuid === owner.accountUuid) return line
        const { organizationUuid: _left, ...rest } = row
        return JSON.stringify({
          ...rest,
          accountUuid: owner.accountUuid,
          ...(owner.organizationUuid ? { organizationUuid: owner.organizationUuid } : {}),
        })
      } catch {
        return line
      }
    })
    .join('\n')
}
