import { isRuleWrite } from '../kernel/rule-write.ts'

/** What an Errand took of the owner, derived from the stored row at read and never stored. The order is the order of the rules. */
export const ERRAND_CLASSES = [
  ['secret', 'A secret or a password'],
  ['file', 'A command that only moves or reads files'],
  ['withheld', 'A command the factory keeps from itself (his yes, sudo, a ruleset write)'],
  ['command', 'Any other command'],
  ['hands', 'No command to run: hands (a device, a portal, a physical step)'],
] as const
export type ErrandClass = (typeof ERRAND_CLASSES)[number][0]

/** Who raised it: a lead's Issue, a request through `ask-human`, or anything else with no Issue. */
export const ERRAND_SOURCES = [
  ['lead', 'Raised by a lead of an Issue'],
  ['ask-human', 'A request through ask-human'],
  ['other', 'Raised by something else'],
] as const
export type ErrandSource = (typeof ERRAND_SOURCES)[number][0]

const FILE_PROGRAMS: ReadonlySet<string> = new Set(['rsync', 'scp', 'cp', 'find', 'ls'])

/** The program a command starts with, past a leading `cd <dir> &&` and variable assignments, without its path. */
function firstProgram(command: string): string {
  const words = command
    .trim()
    .replace(/^cd\s+[^;&|]+(?:&&|;)\s*/, '')
    .split(/\s+/)
  const program = words.find((word) => !/^[A-Za-z_]\w*=/.test(word)) ?? ''
  return program.slice(program.lastIndexOf('/') + 1)
}

export function errandClass(errand: { need: string | null; command: string | null }): ErrandClass {
  if (errand.need === 'secret') return 'secret'
  const command = errand.command?.trim() ?? ''
  if (command !== '' && FILE_PROGRAMS.has(firstProgram(command))) return 'file'
  if (errand.need === 'approval' || /\bsudo\b/.test(command) || isRuleWrite(command)) return 'withheld'
  return command === '' ? 'hands' : 'command'
}

export function errandSource(errand: { issueId: string | null; source: string | null }): ErrandSource {
  if (errand.issueId !== null) return 'lead'
  return errand.source === 'ask-human' ? 'ask-human' : 'other'
}
