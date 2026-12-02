import { readFile } from 'node:fs/promises'
import { parseRoleTable, unknownProgram } from '@software-factory/contract'
import type { Roles } from '../../domains/leads/ports.ts'
import { err, ok, portError } from '../../kernel/result.ts'

/**
 * The role table, read from the tracked file each time it is asked: a change takes effect at the next start or filing. A row
 * that names a program none of `programs` (the profile ids this release has) is refused as a missing row is, naming the row;
 * the other rows still work.
 */
export function fileRoles(path: string, programs: readonly string[]): Roles {
  async function role(name: string) {
    try {
      const entry = parseRoleTable(await readFile(path, 'utf8')).get(name)
      if (!entry) return err(portError('refused', `${path} has no role "${name}"`))
      const unknown = unknownProgram(entry, programs)
      if (unknown) return err(portError('refused', `${path}: ${unknown}`))
      return ok({ tier: entry.tier, effort: entry.effort, ...(entry.program ? { program: entry.program } : {}) })
    } catch (cause) {
      return err(portError('unreadable', `the role table ${path} is unusable: ${String(cause)}`))
    }
  }
  return { lead: () => role('lead'), role }
}
