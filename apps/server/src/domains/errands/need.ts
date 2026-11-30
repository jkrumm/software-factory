import { type Host, type Need, NEEDS } from '../../kernel/hands.ts'
import { isRuleWrite } from '../../kernel/rule-write.ts'
import { normalizeCommand } from './match.ts'

/**
 * What an Errand needs from the owner, said once and stored (`factory.errands.need`), because the answer decides where it
 * shows and whether it may page him at all:
 *
 * - `secret`: the work account's 1Password, a biometric, the mini's sudo password. Only he has it, only on his MacBook: a MacBook dialog.
 * - `hands`: a device, hardware, a portal, a visual check. A MacBook dialog when it carries a command, else Needs you.
 * - `approval`: only his yes, and the command runs on the mini. Needs you shows the command and an Approve button; the
 *   server runs it (`runApproved`). Never a MacBook dialog.
 * - `place`: must run on the MacBook, no secret. Needs you shows the command to copy; the desk pass does not push it as a
 *   dialog (his button "Push what waits to my MacBook" still does).
 */
export { type Need, NEEDS }

export interface NeedInput {
  summary: string
  detail: string | null
  command: string | null
  host: Host | null
}

/**
 * A call of the 1Password CLI: `op` and one of its verbs, global flags (`--account acct`) allowed in between. On the mini
 * `op` hangs on a biometric prompt on the mini, so a command that runs `op` is run on his MacBook, by him (issue 1664:
 * `op item get … | ssh box …` was turned away as agent-doable). A personal ref the cache lacks is not his: `secrets-run read`
 * fetches it and `secrets-run put` creates it through the mini's service account (`VAULT_SECRET` in `errand.ts` refuses
 * the Errand that asks for it). Only the work account, a vault not served, a biometric and a passphrase reach him.
 */
const OP_CALL =
  '\\bop\\s+(?:--?[\\w-]+(?:=\\S+)?\\s+(?:(?!--?\\w)\\S+\\s+)?)*(?:read|signin|signout|run|item|document|inject|whoami|account|vault|user|group|connect|events-api|plugin|service-account)\\b'

/** A secret only he has: the work account's 1Password, a biometric, the sudo password, the secrets reseal (a personal ref the mini serves is not his: `VAULT_SECRET` in `errand.ts`). */
const SECRET = new RegExp(
  `\\bsudo(?:ers)?\\b|\\b1password\\b|\\bbiometric\\b|\\btouch id\\b|\\bface id\\b|\\bsecrets-(?:seed|reseal)\\b|\\bop:\\/\\/|${OP_CALL}|\\bkeychain password\\b|\\bpassphrase\\b|\\bpassword\\b`,
  'i',
)

/** Whether the text names a secret only he has (1Password, a biometric, sudo, a password or passphrase, the reseal). */
export const namesSecret = (text: string): boolean => SECRET.test(text)

/** A physical step or a visual look: a device, hardware, a portal, a click in a page. The one list of the words that decide a need (`needByRule`) and that keep an Errand from the rule screen (`screenByRule`). */
const PHYSICAL =
  /\b(?:device|phone|iphone|ipad|tap|click|portal|dashboard|browser|sign in|log in|login|captcha|2fa|otp|qr|plug|cable|hardware|physical|router|bulb|light|button|app store|testflight|visual)\b/i

/** Whether the words (not a command) name a physical step or a look: a device, hardware, a portal, a click. */
export const namesPhysical = (text: string): boolean => PHYSICAL.test(text)

/** A command addressed to the mini over ssh: the command is the part after the host, and it runs there. */
const SSH_MINI = /^\s*ssh\s+(?:-\S+\s+(?:\S+\s+)?)*mini\s+([\s\S]+)$/

/** The deploy gate's release of a commit: whoever types it, it is one yes of the owner's. */
const GATE_RELEASE = /\bdeploy-release\b|\bgate\.py\s+release\b|\bgate\s+release\b/i

/** The command as the mini runs it: `ssh <alias> 'x'` is `x` there. Null when the command is not addressed to the mini. */
export function miniPart(command: string): string | null {
  return SSH_MINI.exec(command)?.[1]?.trim() ?? null
}

/** A command that runs on the mini and asks of the owner only his yes. */
export function isApprovalCommand(command: string): boolean {
  if (SECRET.test(command)) return false
  return miniPart(command) !== null || GATE_RELEASE.test(command)
}

/**
 * The need an Errand's shape settles, or null when only its words can say (the need the lead stated decides then, and `hands`
 * is the default). A command decides first: a secret word anywhere keeps it his (`secret`), a command addressed to the
 * mini or the gate's release is an `approval`, any other command for the MacBook that names no physical step is `place`.
 */
export function needByRule(input: NeedInput): Need | null {
  const text = `${input.summary}\n${input.detail ?? ''}\n${input.command ?? ''}`
  if (SECRET.test(text)) return 'secret'
  if (input.command !== null) {
    if (isApprovalCommand(input.command)) return 'approval'
    if (isRuleWrite(input.command)) return 'place'
    if (input.host === 'iphone' || input.host === 'portal' || PHYSICAL.test(`${input.summary}\n${input.detail ?? ''}`))
      return 'hands'
    if (input.host === 'macbook') return 'place'
    return null
  }
  if (input.host === 'iphone' || input.host === 'portal' || PHYSICAL.test(text)) return 'hands'
  return null
}

/**
 * The need to store: the rule's, else the one the lead stated, else `hands`. Only the rule makes an `approval` (the server
 * runs what it vouches for: a lead's word is not enough), and a stated `place` needs a command to place. One statement
 * outranks the rule: `place` over its `hands` for a command a fixed MacBook verb runs, where the hands words are prose
 * about a command that is fully known.
 */
export function needOf(input: NeedInput, stated?: Need | null): Need {
  const byRule = needByRule(input)
  if (byRule === 'hands' && stated === 'place' && macbookVerbOf(input.command, input.host) !== null) return 'place'
  if (byRule !== null) return byRule
  if (stated === 'secret' || stated === 'hands') return stated
  if (stated === 'place' && input.command !== null) return 'place'
  return 'hands'
}

/**
 * A command addressed to the mini as the shell on the mini runs it: ssh joins its arguments with spaces and hands the line to the login
 * shell, so the part after the host is shell text, quotes included. Run here, that is `eval` of the same text.
 */
export function miniShellLine(command: string): string {
  const inner = miniPart(command)
  return inner === null ? command : `eval "set -- ${inner.replace(/(["\\$`])/g, '\\$1')}"; sh -c "$*"`
}

/**
 * The one `place` command the factory runs itself: the MacBook's dotfiles brought level with the public repo, optionally
 * followed by `make herdr-app-setup` (the MacBook's own sync verb runs the make targets its pulled range touched, so the
 * line says the same thing). Anything else, a flag or another word included, stays on Needs you.
 */
const SYNC_COMMAND =
  /^git -C (?:~|\$HOME)\/SourceRoot\/dotfiles pull --ff-only(?:\s*(?:&&|;)\s*make (?:-C (?:~|\$HOME)\/SourceRoot\/dotfiles )?herdr-app-setup)?$/

/** Whether a command is exactly the dotfiles sync (whitespace aside). */
export const isSyncCommand = (command: string): boolean => SYNC_COMMAND.test(command.replace(/\s+/g, ' ').trim())

/**
 * The reports the gate's `report <name>` verb runs: one fixed read-only command each, mirrored by the MacBook's
 * `dotfiles/config/macbook-reports.tsv`. A command that is not exactly one of these is not a report.
 */
export const MACBOOK_REPORTS: Readonly<Record<string, string>> = {
  'smb-mounts': 'mount | grep smbfs',
  'ntfy-mac-update-check': 'ntfy-mac update --check',
}

/**
 * The command lines the MacBook's gate runs with no dialog once the owner granted their class, byte for byte outside their
 * slots: a mirror of `dotfiles/config/macbook-auto-classes.tsv`, which `dotfiles/scripts/ask-human.sh help` lists to a
 * session, and of the slot patterns of `auto_template_regex` in the gate script of `dotfiles/scripts`. Its `secrets-seed` and
 * `claude-relogin` rows are left out: a secret and a login stay an Errand (`macbook-self.ts`). The read roots and the grants
 * are not mirrored: only the gate knows them.
 */
export const MACBOOK_FORMS = [
  { class: 'collect', form: 'ls -la <PATH>' },
  { class: 'collect', form: 'find <PATH> -maxdepth <N> -type f -mtime -<N>' },
  { class: 'collect', form: '<TOOL> --version' },
  { class: 'collect', form: 'tail -n <N> ~/Library/Logs/<LOG>' },
  { class: 'repo-sync', form: 'git -C ~/SourceRoot/<REPO> pull --ff-only && make -C ~/SourceRoot/<REPO> macbook-sync' },
  { class: 'repo-proof', form: 'make -C ~/SourceRoot/<REPO> macbook-proof' },
  { class: 'open-login', form: "open '<URL>'" },
] as const

export type MacbookClass = (typeof MACBOOK_FORMS)[number]['class']

const FORM_SLOTS: Readonly<Record<string, string>> = {
  '<N>': '[0-9]{1,4}',
  '<REPO>': '[A-Za-z0-9][A-Za-z0-9._-]{0,63}',
  '<TOOL>':
    '(?!(?:sudo|su|doas|reboot|shutdown|halt|rm|srm|yes|login|logout|pbpaste|pbcopy) )[A-Za-z][A-Za-z0-9._+-]{0,40}',
  '<PATH>': '~(?:/[A-Za-z0-9._@+=,-]+)*/?',
  '<LOG>': '[A-Za-z0-9._@+=,-]+(?:/[A-Za-z0-9._@+=,-]+)*',
  '<URL>': 'https://[A-Za-z0-9][A-Za-z0-9.-]*(?::[0-9]{1,5})?(?:[/?#][A-Za-z0-9._~/?#&=%:@,+-]*)?',
}

/** A form as an anchored pattern; every `<REPO>` of one form names the same repo. */
function formPattern(form: string): RegExp {
  let repos = 0
  const source = form
    .split(/(<[A-Z]+>)/)
    .map((part) => {
      const slot = FORM_SLOTS[part]
      if (slot === undefined) return part.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
      if (part !== '<REPO>') return slot
      return repos++ === 0 ? `(?<repo>${slot})` : '\\k<repo>'
    })
    .join('')
  return new RegExp(`^${source}$`)
}

const FORM_PATTERNS = MACBOOK_FORMS.map((row) => ({ class: row.class, pattern: formPattern(row.form) }))

/** The gate runs at most this many `collect` forms joined by `;` as one line. */
const MAX_JOINED = 8

/** The class of the auto-run form this command is exactly, or null. */
export function macbookFormOf(command: string): MacbookClass | null {
  const line = command.trim()
  if (line.includes('..')) return null
  const whole = FORM_PATTERNS.find((row) => row.pattern.test(line))
  if (whole) return whole.class
  if (!line.includes(';')) return null
  const parts = line.replace(/;$/, '').split(';')
  const collected = parts.every((part) =>
    FORM_PATTERNS.some((row) => row.class === 'collect' && row.pattern.test(part.replace(/^ | $/g, ''))),
  )
  return collected && parts.length <= MAX_JOINED ? 'collect' : null
}

/** `git -C ~/SourceRoot/<name> pull --ff-only` for one checkout under the owner's `~/SourceRoot`. */
const REPO_PULL = /^git -C (?:~|\$HOME)\/SourceRoot\/([a-z0-9][a-z0-9._-]*) pull --ff-only$/

/** A fixed verb of the MacBook's gate (`<verb> [<name>]` over the dedicated key): never anything but these three. */
export type MacbookVerb =
  | { verb: 'dotfiles-sync' }
  | { verb: 'report'; name: string }
  | { verb: 'repo-pull'; name: string }

/** The words that go over ssh: the verb and its one validated name. */
export const verbWords = (verb: MacbookVerb): string[] =>
  verb.verb === 'dotfiles-sync' ? [verb.verb] : [verb.verb, verb.name]

/** The MacBook verb that is exactly this command, or null. Hosts other than the MacBook (or none named) never match. */
export function macbookVerbOf(command: string | null, host: Host | null): MacbookVerb | null {
  if (command === null || (host !== null && host !== 'macbook' && host !== 'any')) return null
  const line = normalizeCommand(command)
  if (isSyncCommand(line)) return { verb: 'dotfiles-sync' }
  for (const [name, text] of Object.entries(MACBOOK_REPORTS)) if (line === text) return { verb: 'report', name }
  const pull = REPO_PULL.exec(line)
  const repo = pull?.[1]
  return repo === undefined || repo === 'dotfiles' ? null : { verb: 'repo-pull', name: repo }
}

/** Runs of a pushed or approved command that came back unsuccessful before it is no longer offered unchanged. */
export const MAX_RUN_TRIES = 2

/**
 * What the lead or the asker is told when the pushed command ran (exit 0) and the Errand's check still says the step is
 * needed: the command is not pushed again (a second run may repeat a side effect), and the next one must be safe to repeat.
 */
export const ranStillNeededNote = (checkLine: string): string =>
  `its command ran on the MacBook (exit 0) and its check still says the step is needed${checkLine === '' ? '' : ` (${checkLine})`}; the command was not pushed again. Look at what it did, then raise it again with a command that is safe to repeat (look before create) and a check that exits 0 only on positive evidence that the step is missing, never \`! <cmd>\`, which reads any error as "needed" (a new \`--call\` id for an Errand, the same key for a request)`

/** What the lead or the asker is told when its command failed twice. */
export const failedTwiceNote = (head: string): string =>
  `its command failed ${MAX_RUN_TRIES} times${head === '' ? '' : ` (${head})`} and was not offered a third time unchanged: raise it again with a corrected command (a new \`--call\` id for an Errand, the same key for a request)`
