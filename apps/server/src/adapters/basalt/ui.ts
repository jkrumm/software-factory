import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { BasaltUi } from '../../domains/leads/ports.ts'
import { BASALT_RECORD, Profiles } from './sources.ts'

/**
 * The skill the basalt hook names for a UI edit, by its routing: `basalt-site` when every declared root is a site or tokens
 * profile, else `basalt-design`. The hook is the file the install writes beside the repo's UI, and it is basalt-ui's.
 */
export function basaltUiSkill(): BasaltUi {
  return {
    async skill(worktree) {
      if (!existsSync(join(worktree, '.basalt', 'hook.mjs'))) return null
      try {
        const record = Profiles.parse(JSON.parse(readFileSync(join(worktree, BASALT_RECORD), 'utf8')))
        const profiles = Object.keys(record.roots).length > 0 ? Object.values(record.roots) : [record.profile]
        return profiles.every((profile) => profile === 'site' || profile === 'tokens') ? 'basalt-site' : 'basalt-design'
      } catch {
        return null
      }
    },
  }
}
