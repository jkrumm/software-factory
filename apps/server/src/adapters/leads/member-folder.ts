import { mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { MemberName } from '../../kernel/events.ts'
import { err, ok, portError, type Result } from '../../kernel/result.ts'

/** Makes the folder of a chat's drafts; what an earlier session left in it stays. */
export async function draftFolder(folder: string): Promise<Result<void>> {
  try {
    await mkdir(folder, { recursive: true })
    return ok(undefined)
  } catch (cause) {
    return err(portError('gone', `the chat's folder ${folder}: ${String(cause)}`))
  }
}

/** Writes a chat's charter from its parts, in order: the one of its kind and what every chat's says. */
export async function composeCharter(parts: readonly string[], into: string): Promise<Result<void>> {
  try {
    const texts = await Promise.all(parts.map((part) => Bun.file(part).text()))
    await Bun.write(into, texts.join('\n'))
    return ok(undefined)
  } catch (cause) {
    return err(portError('gone', `the chat's charter ${into}: ${String(cause)}`))
  }
}

/**
 * The folder a team member's session starts in: `<dataDir>/members/<member>`, part of no checkout and read by nothing, so
 * what its shell writes there (a redirect, `sed -i`, `git commit`) harms nothing. Emptied for every fresh session: what the
 * last one left, a `CLAUDE.md` or a repo of its own, is not the next one's.
 */
export const memberFolder =
  (dataDir: string) =>
  async (member: MemberName): Promise<Result<string>> => {
    const folder = join(dataDir, 'members', member)
    try {
      await rm(folder, { recursive: true, force: true })
      await mkdir(folder, { recursive: true })
      return ok(folder)
    } catch (cause) {
      return err(portError('gone', `the member folder ${folder}: ${String(cause)}`))
    }
  }
