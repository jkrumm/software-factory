import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseRoleTable, type RoleTable } from '@software-factory/contract'

/**
 * The tracked table of this checkout or release: `config/roles.json`. Run from source it sits three levels above this file; in the
 * compiled executable (`<release>/bin/factory`, whose modules live under `/$bunfs/`) it sits beside the executable's directory.
 */
export function defaultRolesFile(moduleUrl: string, execPath: string): string {
  if (moduleUrl.includes('/$bunfs/')) return join(dirname(dirname(execPath)), 'config', 'roles.json')
  return fileURLToPath(new URL('../../../config/roles.json', moduleUrl))
}

export const DEFAULT_ROLES_FILE = defaultRolesFile(import.meta.url, process.execPath)

export async function loadRoleTable(path: string): Promise<RoleTable> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (cause) {
    throw new Error(`the role table ${path} cannot be read: ${String(cause)}`, { cause: cause })
  }
  try {
    return parseRoleTable(text)
  } catch (cause) {
    throw new Error(`the role table ${path} is unusable: ${cause instanceof Error ? cause.message : String(cause)}`, {
      cause: cause,
    })
  }
}
