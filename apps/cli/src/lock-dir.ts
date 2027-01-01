import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEPLOY_LOCK_HOME_DIR } from '@software-factory/contract'

/** Where the locks, the merge line and what its lands tell each other are kept. */
export function lockDirOf(env: Record<string, string | undefined>): string {
  return env.FACTORY_DEPLOY_LOCK_DIR || join(env.HOME || homedir(), DEPLOY_LOCK_HOME_DIR)
}
