#!/usr/bin/env bun
/**
 * The charters of the team (`team/<member>.md`, rules in docs/architecture.md "The team"). A charter is the system prompt of a
 * standing member and the owner's lever; a rule only the charter holds is lost at the first compaction, so this check holds it to
 * the code:
 * - the eight headings, in order, and no other `##` heading;
 * - every verb of Verbs is a command of the CLI (`apps/cli/src/generated/operations.ts`) that the member's policy row
 *   (`apps/server/src/api/policy.ts`) allows it;
 * - every verb of Refuses is one the row refuses it. A refusal the server enforces inside a route it allows is written with a
 *   qualifier (`issue note --wake`) and listed in NARROWED with the words of policy.ts that carry it;
 * - the word steward names no member (the plan steward loop and the steward loop keep it).
 * A verb of the `team` group with no operation yet is listed in NOT_BUILT; the entry fails once the operation exists.
 *
 * The charter of a chat's agent is `config/thread/charter.md`, or `talk.md` for the standing chat, with `words.md` after it
 * (`domains/threads/seat.ts`). Each pair as it starts has its own shape: at most 6 KB, and every `factory <noun> <verb>`
 * it names in backticks is a command of the CLI that the policy row allows `thread`. `talk.md` alone is at most 60 lines.
 * Usage: `bun scripts/charters.ts [file ...]` (default: every `team/*.md` and the chat's); exits 1 on a problem. Run by make check-quick.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { OPERATIONS } from '../apps/cli/src/generated/operations.ts'
import { permits, ruleFor } from '../apps/server/src/api/policy.ts'
import { VERB_DOCS } from '../packages/contract/src/verb-docs.ts'
import { MEMBER_NAMES, type MemberName } from '../apps/server/src/kernel/events.ts'

const ROOT = join(import.meta.dir, '..')
const POLICY_SOURCE = readFileSync(join(ROOT, 'apps/server/src/api/policy.ts'), 'utf8')

export const HEADINGS = [
  'Mandate',
  'Figure',
  'Wakes on',
  'Shift',
  'Verbs',
  'Refuses',
  'Character',
  'Kill rule',
] as const

/** Commands of the team's own verbs that no operation serves yet (the rows of the team track build them). */
export const NOT_BUILT: ReadonlySet<string> = new Set<string>()

/**
 * A refusal the server enforces inside a route the member may call: the qualified verb, and the words of policy.ts that say it.
 * The check fails when policy.ts stops saying it.
 */
export const NARROWED: Readonly<Record<string, string>> = {
  'issue note --wake': 'never with a\n *   wake: 403',
  'issue cancel (unshipped plan row)': 'only with `shippedElsewhere`',
}

const COMMANDS = new Map(OPERATIONS.map((operation) => [operation.command.join(' '), operation]))

/** The `##` headings outside code fences, in order. */
export function headingsOf(text: string): string[] {
  let fenced = false
  const found: string[] = []
  for (const line of text.split('\n')) {
    if (line.startsWith('```')) fenced = !fenced
    const heading = fenced ? null : /^##\s+(.+?)\s*$/.exec(line)
    if (heading?.[1]) found.push(heading[1])
  }
  return found
}

/** The lines of one section, up to the next `##` heading. */
export function sectionOf(text: string, heading: string): string[] {
  const lines = text.split('\n')
  const start = lines.findIndex((line) => line.trim() === `## ${heading}`)
  if (start < 0) return []
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((line) => /^##\s/.test(line))
  return end < 0 ? rest : rest.slice(0, end)
}

export interface Verb {
  /** the command, two words (`issue cancel`) */
  command: string
  /** what follows the command inside the backticks: a flag or a qualifier, or '' */
  qualifier: string
}

/** The verbs a section names: the first backticked span of each bullet. */
export function verbsOf(lines: readonly string[]): Verb[] {
  const verbs: Verb[] = []
  for (const line of lines) {
    const span = /^-\s+`([^`]+)`/.exec(line)
    if (!span?.[1]) continue
    const words = span[1].trim().split(/\s+/)
    verbs.push({ command: words.slice(0, 2).join(' '), qualifier: words.slice(2).join(' ') })
  }
  return verbs
}

/** The hand-written verbs a charter names, with the route that carries each: the CLI's own, so no operation is generated. */
const HAND_WRITTEN_ROUTES: ReadonlyMap<string, { method: string; path: string }> = new Map([
  ['queue next', { method: 'POST', path: '/v1/queue/next' }],
  ['queue places', { method: 'PUT', path: '/v1/queue/places/{project}' }],
  ['queue lend', { method: 'PUT', path: '/v1/queue/lend' }],
])

/** Whether the member's policy row lets it call a command, or null when the CLI has no such command. */
function allowed(command: string, member: MemberName): boolean | null {
  const operation = COMMANDS.get(command) ?? HAND_WRITTEN_ROUTES.get(command)
  if (!operation) return null
  const rule = ruleFor(operation.method, operation.path.replace(/\{(\w+)\}/g, ':$1'))
  return rule !== undefined && permits(rule, 'member', member)
}

/** The problems of one charter; `member` is the file's name. */
export function problemsOf(member: string, text: string): string[] {
  const problems: string[] = []
  const found = headingsOf(text)
  if (found.join('|') !== HEADINGS.join('|')) {
    problems.push(`headings are [${found.join(', ')}], want [${HEADINGS.join(', ')}]`)
  }
  if (!(MEMBER_NAMES as readonly string[]).includes(member)) {
    problems.push(`"${member}" is no member (MEMBER_NAMES: ${MEMBER_NAMES.join(', ')})`)
    return problems
  }
  const name = member as MemberName

  const verbs = verbsOf(sectionOf(text, 'Verbs'))
  if (verbs.length === 0) problems.push('Verbs names no verb: one bullet per verb, the command in backticks first')
  for (const { command } of verbs) {
    const may = allowed(command, name)
    if (may === null) {
      if (!NOT_BUILT.has(command)) problems.push(`Verbs: "${command}" is no command of the CLI`)
    } else if (NOT_BUILT.has(command)) {
      problems.push(`NOT_BUILT lists "${command}", which the CLI has now: remove it from scripts/charters.ts`)
    } else if (!may) {
      problems.push(`Verbs: the policy row refuses "${command}" to team:${name}`)
    }
  }

  const refused = verbsOf(sectionOf(text, 'Refuses'))
  if (refused.length === 0)
    problems.push('Refuses names no verb: one bullet per refusal, the command in backticks first')
  for (const { command, qualifier } of refused) {
    const full = qualifier ? `${command} ${qualifier}` : command
    const may = allowed(command, name)
    if (may === null) {
      problems.push(`Refuses: "${command}" is no command of the CLI`)
    } else if (qualifier) {
      const words = NARROWED[full]
      if (words === undefined) problems.push(`Refuses: "${full}" is not in NARROWED of scripts/charters.ts`)
      else if (!POLICY_SOURCE.includes(words))
        problems.push(`Refuses: policy.ts no longer says "${words.replace(/\s+/g, ' ')}" for "${full}"`)
      if (!may)
        problems.push(`Refuses: "${full}" is qualified, but the row already refuses "${command}": write it bare`)
    } else if (may) {
      problems.push(`Refuses: the policy row allows "${command}" to team:${name}`)
    }
    if (verbs.some((verb) => verb.command === command && verb.qualifier === qualifier)) {
      problems.push(`"${full}" is in Verbs and in Refuses`)
    }
  }

  const steward = /(?<!plan[ -])\bsteward\b/i.exec(text)
  if (steward) problems.push(`the word steward is the loop's, not a member's (at offset ${steward.index})`)
  return problems
}

export const THREAD_CHARTER_MAX = 6 * 1024

/** The hand-written verbs a chat's agent runs (`plan put`): no operation serves one, so its `callers` say who may. */
const THREAD_HAND_WRITTEN: ReadonlySet<string> = new Set(
  VERB_DOCS.filter((doc) => doc.callers?.includes('thread')).map((doc) => doc.command),
)

/** The problems of the charter of a chat's agent. */
export function threadProblemsOf(text: string): string[] {
  const problems: string[] = []
  const size = Buffer.byteLength(text)
  if (size > THREAD_CHARTER_MAX) problems.push(`${size} bytes, at most ${THREAD_CHARTER_MAX}`)
  // a span is a command of this CLI when it says `factory` or names one bare (`queue set`)
  const named = [...text.matchAll(/`(factory )?([a-z][a-z-]*) ([a-z][a-z-]*)/g)]
    .map(([, prefix, noun, verb]) => ({ prefix, command: `${noun} ${verb}` }))
    .filter(({ prefix, command }) => prefix || COMMANDS.has(command) || THREAD_HAND_WRITTEN.has(command))
    .map(({ command }) => command)
  if (named.length === 0) problems.push('names no factory command')
  for (const command of new Set(named)) {
    const operation = COMMANDS.get(command)
    if (!operation) {
      if (!THREAD_HAND_WRITTEN.has(command)) problems.push(`"${command}" is no command of the CLI`)
      continue
    }
    const rule = ruleFor(operation.method, operation.path.replace(/\{(\w+)\}/g, ':$1'))
    if (!rule || !permits(rule, 'thread')) problems.push(`the policy row refuses "${command}" to thread`)
  }
  return problems
}

export const TALK_CHARTER_LINES = 60

/** A chat's charter as a session gets it: the one of its kind, then what every chat's says (`words.md`). */
export function chatCharter(file: string): string {
  return [file, join(dirname(file), 'words.md')].map((part) => readFileSync(part, 'utf8')).join('\n')
}

/** The problems of one chat charter file, as a session gets it; the standing chat's own file is short too. */
export function chatProblemsOf(file: string): string[] {
  const problems = threadProblemsOf(chatCharter(file))
  const lines = readFileSync(file, 'utf8').trimEnd().split('\n').length
  if (basename(file) === 'talk.md' && lines > TALK_CHARTER_LINES)
    problems.push(`${lines} lines, at most ${TALK_CHARTER_LINES}`)
  return problems
}

/** A chat's charter is told from a member's by its folder. */
const isThreadCharter = (file: string): boolean => basename(dirname(file)) === 'thread'

/** The charters under a directory, or the files named. */
export function charterFiles(args: readonly string[]): string[] {
  if (args.length > 0) return [...args]
  const dir = join(ROOT, 'team')
  return [
    ...readdirSync(dir)
      .filter((file) => file.endsWith('.md'))
      .map((file) => join(dir, file)),
    join(ROOT, 'config/thread/charter.md'),
    join(ROOT, 'config/thread/talk.md'),
  ]
}

if (import.meta.main) {
  const files = charterFiles(process.argv.slice(2))
  let failed = false
  for (const file of files) {
    const member = basename(file, '.md')
    const chat = isThreadCharter(file)
    for (const problem of chat ? chatProblemsOf(file) : problemsOf(member, readFileSync(file, 'utf8'))) {
      console.error(`${file}: ${problem}`)
      failed = true
    }
  }
  if (failed) process.exit(1)
  console.log(`charters ok: ${files.map((file) => basename(file)).join(', ')}`)
}
