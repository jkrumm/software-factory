import type { Host } from '../../kernel/hands.ts'
import { isRuleWrite } from '../../kernel/rule-write.ts'
import { macbookVerbOf, namesAskOfHim, namesHisYes, namesPhysical, needByRule } from './need.ts'

/**
 * A command on the MacBook is the mini's own work: the mini runs any command there over ssh (dotfiles Issue 4014; the
 * owner, 2026-12-01: "everything is allowed"). An Errand or a request for one is refused with that way, unless it needs
 * him: a secret or Touch ID, a physical act, his yes, or an answer that shows ssh could not do it. The alias is the
 * host's setting (`FACTORY_ASK_HUMAN_HOST`); with none the mini has no way to the MacBook and nothing is refused.
 */

export interface MacbookSelfInput {
  summary: string
  detail: string | null
  command: string | null
  host: Host | null
  /** what the lead tried; a request has none, so its own text counts */
  tried?: string
}

/**
 * The quoted answer that makes it his: macOS privacy keeps a folder from an ssh session. The gate's own refusals stay
 * read as they were (`macbook-file`'s `reason: outside|notgranted`, an older note's `auto-run refused:`), so a recorded
 * Errand replays as it was judged.
 */
const SSH_COULD_NOT =
  /\boperation not permitted\b|\bnot below a read root\b|\boutside the read roots?\b|\breason: (?:outside|notgranted)\b|\bauto-run refused: (?:nomatch|notgranted|killswitch)\b|\bnot a class\b|\bnot granted\b|\bhas not granted\b/i

/** Whether the Errand needs the owner himself, whatever machine its command runs on. */
function needsHim(input: MacbookSelfInput & { command: string }): boolean {
  const need = needByRule(input)
  if (need === 'secret' || need === 'approval') return true
  const words = `${input.summary}\n${input.detail ?? ''}`
  return (
    namesPhysical(words) ||
    namesAskOfHim(words, input.command) ||
    namesHisYes(`${words}\n${input.command}`) ||
    // a ruleset or branch-protection write is the owner's own hand
    isRuleWrite(input.command)
  )
}

/**
 * An Errand or a request for a MacBook command the mini runs itself, answered with the way to run it; null when it is a
 * person's. `standalone`: a request, which has no `--tried` to quote an answer under.
 */
export function refuseMacbookSelf(input: MacbookSelfInput, standalone: boolean, alias: string | null): string | null {
  const { command, host } = input
  if (alias === null || command === null || (host !== null && host !== 'macbook' && host !== 'any')) return null
  if (needsHim({ ...input, command })) return null
  if (SSH_COULD_NOT.test(input.tried ?? `${input.summary}\n${input.detail ?? ''}`)) return null
  // the factory runs this one itself, with no dialog (`verbFor`)
  if (macbookVerbOf(command, host) !== null) return null
  const quote = standalone ? "in the request's text" : 'under `--tried`'
  return `a MacBook command that needs no secret and no physical act is the mini's own work, not an Errand: run it yourself, \`ssh ${alias} '<cmd>'\` (\`ssh -t ${alias}\` is a shell). Copy a file with \`macbook-file ls|get|put\`, or with scp or rsync from the mini to \`${alias}:<path>\`. Raise it only when it needs the owner (a secret, Touch ID, a physical act, or the owner's yes: say which in the summary, in those words), or when ssh was refused by macOS privacy (\`Operation not permitted\`): quote that answer ${quote}. A MacBook that does not answer is a wait, not an Errand. Nothing was raised.`
}
