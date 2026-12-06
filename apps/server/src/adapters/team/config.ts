import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { parseTeamConfig, type TeamConfig } from '../../domains/team/wakes.ts'

/** The tracked config of this checkout or release: `config/team.json`. */
const DEFAULT_TEAM_FILE = fileURLToPath(new URL('../../../../../config/team.json', import.meta.url))

/** Reads and parses the team config; the error names the file. */
export async function loadTeamConfig(path: string = DEFAULT_TEAM_FILE): Promise<TeamConfig> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (cause) {
    throw new Error(`the team config ${path} cannot be read: ${String(cause)}`, { cause })
  }
  try {
    return parseTeamConfig(text)
  } catch (cause) {
    throw new Error(`the team config ${path} is unusable: ${cause instanceof Error ? cause.message : String(cause)}`, {
      cause,
    })
  }
}
