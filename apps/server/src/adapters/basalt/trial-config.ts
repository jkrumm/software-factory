import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { type PageTrialConfig, parsePageTrialConfig } from '../../domains/basalt/trial.ts'

/** The tracked config of this checkout or release: `config/page-trial.json`. */
const DEFAULT_TRIAL_FILE = fileURLToPath(new URL('../../../../../config/page-trial.json', import.meta.url))

/** Reads and parses the page-trial config; the error names the file. */
export async function loadPageTrialConfig(path: string = DEFAULT_TRIAL_FILE): Promise<PageTrialConfig> {
  try {
    return parsePageTrialConfig(await readFile(path, 'utf8'))
  } catch (cause) {
    throw new Error(
      `the page trial config ${path} is unusable: ${cause instanceof Error ? cause.message : String(cause)}`,
      {
        cause,
      },
    )
  }
}
