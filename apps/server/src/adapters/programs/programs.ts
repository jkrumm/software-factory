import type { LeadSettings } from '../leads/settings.ts'
import type { LeadProgram } from '../../domains/leads/ports.ts'
import { claudeCode } from './claude-code.ts'
import { openCode } from './opencode.ts'

/** The programs a lead may run: the profiles this release has. A role row may name one of their ids. */
export function leadPrograms(s: LeadSettings): LeadProgram[] {
  return [
    claudeCode({
      ...(s.claudeBin ? { bin: s.claudeBin } : {}),
      ...(s.pretrustBin ? { pretrustBin: s.pretrustBin } : {}),
      accountsFile: s.accountsFile,
      home: s.home,
    }),
    openCode({ bin: s.openCodeBin, pluginDir: s.openCodePlugin, dbDir: s.openCodeDbDir }),
  ]
}
