import type { Id } from '../../kernel/ids.ts'
import { type Host, HOSTS, hostOf } from '../../kernel/hands.ts'
import { err, ok, type Result } from '../../kernel/result.ts'
import { WORKFLOWS } from '../../kernel/workflows.ts'
import type { ErrandCard, ErrandScreenAnswer, ErrandScreenRequest } from '@software-factory/contract'
import { givenCard } from '../../kernel/errand-card.ts'
import type { MissingFields } from '../../kernel/missing-fields.ts'
import { NEED_KEY_RE, THING_FORM, thingOf } from './match.ts'
import { isRuleWrite } from '../../kernel/rule-write.ts'
import { isApprovalCommand, namesPhysical, namesSecret, type Need, needByRule } from './need.ts'
import { refuseMacbookSelf } from './macbook-self.ts'
import {
  refuseEmptyPlace,
  refuseKeyless,
  refuseOffMacbook,
  refuseRunItYourself,
  refuseSplitLine,
  STATED_NEEDS,
  type StatedNeed,
} from './triage.ts'

export type ErrandId = Id<'errand'>

export interface ErrandInput {
  summary: string
  detail: string | null
}

/** An Errand as a lead raises it: also what it tried before it asked for a person's hands. */
export interface ErrandRaised extends ErrandInput {
  tried: string
  /** the standing "do it yourself" word the lead raises under, having tried (`--under`); null or absent with none */
  under?: string | null
  /** a shell command that exits 0 while the Errand is still needed, for what a machine can observe; null when there is none */
  check: string | null
  /** a shell command that exits 0 when the step is done (`--done-when`); run before the Errand is raised; null when there is none */
  doneWhen: string | null
  /** the command the owner runs on his MacBook, pushed to it as a dialog by his Run (an incident's at once); null when there is none */
  command: string | null
  /** where the hands must be; the MacBook when there is a command and none is named, null otherwise (read from the words) */
  host: Host | null
  /** the lead's own name for the need (`--need-key`): another open Errand under the same name, of this repo or of another the store lets it join, is the same Errand; null when it gave none */
  needKey: string | null
  /** what it is about, in plain words (`--about`), as given; null when it gave none */
  about: string | null
  /** the one thing it is about, as `<kind>:<id>` (`--thing`); null when it gave none */
  thing: string | null
  /** the open Errand the lead waits on instead of its own (`--join`); null when it named none */
  join: string | null
  /** what the lead says it needs from the owner (`--need`); required */
  need: StatedNeed
  /** the card fields the lead gave; null or absent when none */
  card?: ErrandCard | null
}

const MAX_SUMMARY = 200
const MAX_DETAIL = 4000
const MAX_TRIED = 2000
const MAX_CHECK = 2000

/** Reads an Errand: one line for the owner, and the steps his hands must take. */
export function readErrand(raw: unknown): Result<ErrandRaised, MissingFields> {
  const body = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const problems: string[] = []
  const summary = typeof body.summary === 'string' ? body.summary.trim() : ''
  if (summary === '') problems.push('summary')
  if (summary.length > MAX_SUMMARY) problems.push(`summary (longer than ${MAX_SUMMARY} characters)`)
  const detail = typeof body.detail === 'string' && body.detail.trim() !== '' ? body.detail.trim() : null
  if (detail !== null && detail.length > MAX_DETAIL) problems.push(`detail (longer than ${MAX_DETAIL} characters)`)
  const tried = typeof body.tried === 'string' ? body.tried.trim() : ''
  if (tried === '') problems.push('tried (what you ran or checked before asking for a person\'s hands: --tried "...")')
  if (tried.length > MAX_TRIED) problems.push(`tried (longer than ${MAX_TRIED} characters)`)
  const check = typeof body.check === 'string' && body.check.trim() !== '' ? body.check.trim() : null
  if (check !== null && check.length > MAX_CHECK) problems.push(`check (longer than ${MAX_CHECK} characters)`)
  const doneWhen = typeof body.doneWhen === 'string' && body.doneWhen.trim() !== '' ? body.doneWhen.trim() : null
  if (doneWhen !== null && doneWhen.length > MAX_CHECK) problems.push(`doneWhen (longer than ${MAX_CHECK} characters)`)
  const command = typeof body.cmd === 'string' && body.cmd.trim() !== '' ? body.cmd.trim() : null
  if (command !== null && command.length > MAX_CHECK) problems.push(`cmd (longer than ${MAX_CHECK} characters)`)
  const named = typeof body.host === 'string' && body.host.trim() !== '' ? body.host.trim() : null
  if (named !== null && !(HOSTS as readonly string[]).includes(named))
    problems.push(`host (one of ${HOSTS.join(', ')})`)
  const needKey = typeof body.needKey === 'string' && body.needKey.trim() !== '' ? body.needKey.trim() : null
  if (needKey !== null && !NEED_KEY_RE.test(needKey))
    problems.push('needKey (a short lowercase name: a-z, 0-9, . _ : / -, at most 80 characters)')
  const about = typeof body.about === 'string' && body.about.trim() !== '' ? body.about.trim() : null
  const thing = thingOf(body.thing)
  if (thing === null) problems.push(THING_FORM)
  const join = typeof body.join === 'string' && body.join.trim() !== '' ? body.join.trim() : null
  const stated = typeof body.need === 'string' ? body.need.trim() : ''
  const need = (STATED_NEEDS as readonly string[]).includes(stated) ? (stated as StatedNeed) : null
  // a step done by hand with no command to give (a battery, a permission) is `hands` at any host
  const byHand = named === 'portal' || named === 'iphone' || (need === 'hands' && named === 'any')
  if ((need === 'secret' || need === 'hands') && command === null && !byHand)
    problems.push(
      "cmd (the command he runs, copy-ready: --cmd '<command>' --host macbook; or --host portal or --host iphone for a step in a web portal or on the phone, or --need hands --host any for a step done by hand with no command)",
    )
  if (need === null)
    problems.push(
      'need (what it needs from the owner, one of secret, hands or place: --need secret|hands|place; secret is what only he has (the work-account 1Password, a biometric or a password; a personal 1Password ref the mini serves is not: secrets-run read and put), hands a device, a portal or a physical step, place a command that must run on his MacBook)',
    )
  if (problems.length > 0 || need === null || thing === null) {
    return err({ kind: 'missing_field', fields: problems, detail: `an Errand needs: ${problems.join(', ')}` })
  }
  return ok({
    summary,
    detail,
    about,
    thing: thing.thing,
    join,
    tried,
    under: typeof body.under === 'string' && body.under.trim() !== '' ? body.under.trim() : null,
    check,
    doneWhen,
    command,
    host: (named as Host | null) ?? (command === null ? null : 'macbook'),
    needKey,
    need,
    card: givenCard(body),
  })
}

/**
 * Every rule that refuses a raise by the Errand's shape alone, before an Issue waits on it: the first that refuses, with
 * its name for the count. The host's own work, a command no dialog can run and an empty place (`triage.ts`).
 */
export function raiseRefusal(read: ErrandRaised, macbook: string | null): { rule: string; detail: string } | null {
  const rules: [string, () => string | null][] = [
    ['split_line', () => refuseSplitLine(read)],
    ['not_yet', () => refuseNotYet(read)],
    ['host_class', () => refuseHostClass(read)],
    ['undialogable', () => refuseUndialogable(read)],
    ['run_it_yourself', () => refuseRunItYourself(read)],
    ['keyless', () => refuseKeyless(read)],
    ['off_macbook', () => refuseOffMacbook(read)],
    ['macbook_self', () => refuseMacbookSelf(read, false, macbook)],
    ['empty_place', () => refuseEmptyPlace(read, read.need)],
  ]
  for (const [rule, refuses] of rules) {
    const detail = refuses()
    if (detail !== null) return { rule, detail }
  }
  return null
}

/** How much of each of the steward's two shell texts the detail keeps, and the most a stored detail holds. */
const STEWARD_WORDS_MAX = 1_500

const cutTo = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max)} … (cut)`)

/**
 * A steward's Errand as it is stored. The steward is a model over untrusted stall text, so nothing it wrote is runnable: no
 * check the factory runs and no command a dialog, a fixed verb or an approval could run. Both stay in the detail as words
 * for a person, who closes the Errand by hand like any with no check. The rules of its shape judge it before this.
 */
export function asWordsOnly(read: ErrandRaised): ErrandRaised {
  const { command, check, doneWhen } = read
  if (command === null && check === null && doneWhen === null) return read
  const words = [
    "The steward wrote what follows from the stall's own text. The factory runs none of it: read it before you run it.",
    ...(doneWhen === null
      ? []
      : [`How to confirm it (as written, exit 0 means done): ${cutTo(doneWhen, STEWARD_WORDS_MAX)}`]),
    ...(check === null
      ? []
      : [`How to confirm it (as written, exit 0 means still needed): ${cutTo(check, STEWARD_WORDS_MAX)}`]),
    ...(command === null ? [] : [`The command it named: ${cutTo(command, STEWARD_WORDS_MAX)}`]),
  ].join('\n')
  const room = MAX_DETAIL - words.length - 2
  const own = read.detail === null ? null : cutTo(read.detail, room - ' … (cut)'.length)
  return {
    ...read,
    detail: own === null ? words : `${own}\n\n${words}`,
    check: null,
    doneWhen: null,
    command: null,
    host: null,
    // `place` is a command for his MacBook, and there is none left to place
    need: read.need === 'place' ? 'hands' : read.need,
  }
}

/** What a host class reads of an Errand or a request: the words, what the lead tried, the command he would run. */
export type HostClassInput = Pick<ErrandRaised, 'summary' | 'detail' | 'tried' | 'command' | 'host'>

interface HostClass {
  name: string
  /** the summary and detail, lowercased, name this class */
  names: RegExp
  /** the lead's `tried` shows the class was already worked through; absent, nothing does */
  settledBy?: RegExp
  /** the Errand's own shape settles the class, whatever its words say; absent, nothing does */
  settled?: (input: HostClassInput) => boolean
  /** the route to take instead */
  route: string
}

/**
 * What stays the owner's in a secret: a biometric, a passphrase, the work organisation's account, the built-in Private vault,
 * a portal token, a sign-in. The service account of the mini reaches none of these, so the class below never names them.
 */
const HIS_SECRET =
  /\bbiometric|\btouch id\b|\bface id\b|\bpassphrase\b|\bwork (?:organi[sz]ation|account)\b|\bcareerpartner\b|\bprivate vault\b|\bop:\/\/private\/|\bportal token\b|\bsigned in\b|\bsign in\b/

/** What `secrets-run` itself answers when it cannot serve a ref: quoted under `tried`, the Errand is a real one. */
const SECRETS_RUN_REFUSED =
  /\bnot served\b|\bwork account\b|\bcareerpartner\b|\bnot in (?:the )?(?:cache|service account)|\bneither the cache nor\b|\bsecrets-run\b[^\n]{0,60}\b(?:rate[- ]?limit|fails? closed)|\bfails? closed\b[^\n]{0,60}\bsecrets-run\b|\brate[- ]?limit[^\n]{0,60}\bsecrets-run\b/

/** A web form or another vault product: a field or item there is a person's step, not 1Password's. */
const NOT_ONEPASSWORD =
  /\b(?:admin|dashboard|portal|web ?(?:site|form|page)|console|hashicorp|shopify|jira|notion|airtable)\b/

const VAULT_SIDE = String.raw`(?:1password|\bsecrets?\b|\bvault\b)`

const VAULT_SECRET: HostClass = {
  name: 'a secret in a vault the mini serves',
  names: new RegExp(
    [
      // a reseal of the cache
      String.raw`\b(?:re-?seal|secrets-(?:re)?seal|secrets-seed)\b`,
      // the secrets cache of the mini lacks something, or an op:// ref is missing from it
      String.raw`\b(?:secrets|mini'?s?)[ -]cache\b[^\n]{0,80}\b(?:lacks?|missing|absent|not in)\b`,
      String.raw`\b(?:lacks?|missing|absent|not in)\b[^\n]{0,60}\b(?:secrets|mini'?s?)[ -]cache\b`,
      // an op:// path missing from a cache, or a ref when the text itself names the vault side (1Password, secrets, a vault, the mini):
      // the cache is identified by what the text says about it, never by a list of the caches it is not
      String.raw`\bop:\/\/\S*[^\n]{0,80}\b(?:missing|lacks?|absent|not in)\b[^\n]{0,40}\bcache\b`,
      String.raw`(?:(?<=${VAULT_SIDE}[\s\S]*)|(?=[\s\S]*${VAULT_SIDE}))\b(?:refs?|references?)\b[^\n]{0,80}\b(?:missing|lacks?|absent|not in)\b[^\n]{0,40}\bcache\b`,
      // a new field on an item, or an item or field made in 1Password or a vault
      String.raw`\b(?:creat(?:e|es|ing)|add(?:s|ing)?)\b[^\n]{0,80}\bfield\b[^\n]{0,40}\b(?:on|in|to)\b[^\n]{0,20}\bitem\b`,
      String.raw`\b(?:1password|vault|op:\/\/)[^\n]{0,80}\b(?:creat(?:e|es|ing)|add(?:s|ing)?)\b[^\n]{0,60}\b(?:field|item)\b`,
      String.raw`\b(?:creat(?:e|es|ing)|add(?:s|ing)?)\b[^\n]{0,60}\b(?:field|item)\b[^\n]{0,40}\b(?:in|to|of)\b[^\n]{0,30}(?:\b1password\b|\bvault\b|op:\/\/)`,
    ].join('|'),
  ),
  settledBy: SECRETS_RUN_REFUSED,
  // a command that runs the full seal on his MacBook is his biometric pass whatever its words say
  settled: (input) =>
    HIS_SECRET.test(`${input.summary}\n${input.detail ?? ''}\n${input.tried}`.toLowerCase()) ||
    // a web-form word settles the class unless the text also names 1Password, an op:// ref or the secrets cache
    (NOT_ONEPASSWORD.test(`${input.summary}\n${input.detail ?? ''}`.toLowerCase()) &&
      !/op:\/\/|1password|\b(?:secrets|mini'?s?)[ -]cache\b/.test(
        `${input.summary}\n${input.detail ?? ''}`.toLowerCase(),
      )) ||
    /\bsecrets-(?:seed|reseal)/.test(input.command ?? ''),
  route:
    'the mini reads and creates a personal 1Password secret itself, through its service account: `secrets-run read op://<vault>/<item>/<field>` fetches a ref its cache lacks and keeps it, `secrets-run put op://<vault>/<item>/<field>` creates the item or field (`--generate` for a random value, a value on stdin otherwise). Run them; raise the Errand only if secrets-run refuses (the work account, a vault not served, the rate limit) and quote that refusal under `--tried`',
}

/**
 * What the host does for a lead, found by what an Errand names (the burn-in of 2026-11-07..10: five of nine Errands
 * were not hands). A turn-away at raise costs a refused call; one at the screen costs the Issue its wait.
 */
const HOST_CLASSES: readonly HostClass[] = [
  {
    name: 'a door token or a door route',
    names: /\bdoor (?:token|route)|\broute-set\b|\bmonitor routes?\b|\bhyperdx\b.*\broutes?\b/,
    route:
      'mint a token with `factory door token new <source>` (offline, on the host) and route a monitor to any project with `factory door route-set --source <s> --monitor <m> --repo <project> --issue <id>` (a lead may route or move a monitor to any project; the route records your Issue; a work repo hears the owner only)',
  },
  {
    name: 'an install',
    names:
      /\b(?:brew|apt(?:-get)?)\s+install\b|\binstall(?:ing|s)?\b.*\b(?:exiftool|magick|imagemagick|ffmpeg|poppler|tesseract)\b|\b(?:exiftool|magick|imagemagick|ffmpeg|poppler|tesseract)\b.*\binstall/,
    route:
      'an install is a Makefile target of the repo that needs it (`brew install` through it, run with `make -C <worktree> <target>`); add the target, run it, and ship',
  },
  {
    name: 'a sudo step',
    names: /\bsudo\b/,
    settledBy: /without sudo|no sudo|non-sudo|user-level/,
    // the mini's sudo password is the owner's and MacBook-only: a root step the lead cannot avoid is his command on his MacBook
    settled: (input) => input.command !== null && input.host === 'macbook',
    route:
      "first look for a way without root (brew, a user-level launchd agent, a path under the home directory, a Makefile target) and run it; if none exists, raise the Errand with the command the owner runs on his MacBook (`--cmd '<the sudo command>' --host macbook`, as `sudo -S` with the password piped in on stdin: the dialog has no terminal, so a bare `sudo` or `ssh -t` is refused). The mini's sudo password is deliberately MacBook-only: never read it with `op` or `secrets-run`",
  },
  {
    name: 'a verdict pointer for a Report',
    names:
      /\bverdict\b.*\bpointer\b|\bpointer\b.*\bverdict\b|\b(?:needs you|yours)\b.*\b(?:not|n't|never)\b.*\b(?:show|appear|list)|\b(?:does not|doesn't|did not|didn't)\s+(?:show|appear)\b.*\b(?:needs you|yours)\b/,
    route:
      'a Report shows in Yours when it was filed with `--comments-within <hours>` (`artifact submit` and `artifact new`): file it so, and ship. One that was and does not show is a defect of the factory, not a person\'s hands: `factory signal file --from agent:<your repo> --repo software-factory --title "..." --text "the Report id, what Yours shows"`',
  },
  VAULT_SECRET,
]

/** An Errand that asks a person for what the host does for the lead: the refusal says which class and the route to take. */
export function refuseHostClass(input: ErrandRaised): string | null {
  return refuseClasses(HOST_CLASSES, input)
}

/**
 * A request (`factory errand request`, the path of ask-human) for a secret the mini reads or creates itself. A request has no
 * `tried`: the refusal of secrets-run counts when its own text quotes it.
 */
export function refuseVaultSecret(input: Omit<HostClassInput, 'tried'>): string | null {
  return refuseClasses([VAULT_SECRET], { ...input, tried: `${input.summary}\n${input.detail ?? ''}` })
}

function refuseClasses(classes: readonly HostClass[], input: HostClassInput): string | null {
  const text = `${input.summary}\n${input.detail ?? ''}`.toLowerCase()
  const tried = input.tried.toLowerCase()
  for (const host of classes) {
    if (!host.names.test(text) || host.settledBy?.test(tried) || host.settled?.(input)) continue
    return `an Errand is for a person's hands, and ${host.name} is not: ${host.route}. Nothing was raised.`
  }
  return null
}

/** `ssh` options that take their value as the next word. */
const SSH_VALUE_FLAGS = new Set('bcDEeFIiJLlmOopQRSWw'.split('').map((flag) => `-${flag}`))

/** Whether a command allocates a TTY over ssh (`-t`, `-tt`, `-nt`, `-o RequestTTY=yes|force`): the dialog has none to give. */
function sshAllocatesTty(command: string): boolean {
  for (const call of command.matchAll(/(?:^|[\s;&|(`'"])ssh(?=\s)([^;&|\n`'")]*)/g)) {
    const words = (call[1] ?? '').trim().split(/\s+/).filter(Boolean)
    for (let at = 0; at < words.length; at++) {
      const word = words[at] ?? ''
      if (!word.startsWith('-')) break
      if (/^-[A-Za-z]*t[A-Za-z]*$/.test(word)) return true
      if (word === '-o' && /^RequestTTY=(?:yes|force)$/i.test(words[at + 1] ?? '')) return true
      if (SSH_VALUE_FLAGS.has(word)) at++
    }
  }
  return false
}

/** `sudo` options that take their value as the next word. */
const SUDO_VALUE_FLAGS = new Set('ughpCrtTU'.split('').map((flag) => `-${flag}`))

/** Whether a command runs `sudo` that would ask for a password on a terminal: no `-S` (stdin) or `-n` (never ask). */
function interactiveSudo(command: string): boolean {
  for (const call of command.matchAll(/(?<![\w-])sudo(?![\w-])((?:\s[^;&|'"`\n]*)?)/g)) {
    const words = (call[1] ?? '').trim().split(/\s+/).filter(Boolean)
    let quiet = false
    for (let at = 0; at < words.length; at++) {
      const word = words[at] ?? ''
      if (!word.startsWith('-') || word === '--') break
      if (word === '--stdin' || word === '--non-interactive' || /^-[A-Za-z]*[Sn][A-Za-z]*$/.test(word)) quiet = true
      if (SUDO_VALUE_FLAGS.has(word)) at++
    }
    if (!quiet) return true
  }
  return false
}

const NO_TTY_ROUTE =
  'pipe the password on local stdin into `sudo -S`, which needs no terminal: `op read "op://Private/<ref>/password" --account <account> | ssh <host> \'sudo -S <cmd>\'` (docs: dotfiles `docs/global-reference.md` §Sudo on a server), and run it through `hc run` where it must outlive the dialog'

/**
 * A command the owner's dialog cannot run: it runs without a terminal, so `ssh -t` fails ("not a tty") and a `sudo` with no
 * `-S` asks for a password nobody can type (burn-in 2026-11-15: two Errands reached him with a command that could not run).
 * Null when it can; the refusal names the way that does.
 */
export function refuseUndialogable(input: ErrandRaised): string | null {
  const { command } = input
  if (command === null) return null
  if (sshAllocatesTty(command))
    return `the command allocates a terminal over ssh (\`-t\`), and the dialog runs it with none: it would fail with "not a tty". Drop \`-t\`: ${NO_TTY_ROUTE}. Nothing was raised.`
  if (interactiveSudo(command))
    return `the command runs \`sudo\` without \`-S\`, which asks for a password on a terminal the dialog does not have: ${NO_TTY_ROUTE}. Nothing was raised.`
  return null
}

/** A request a lead queued with `ask-human.sh` while it raised its Errand: the Errand is then a sentence the desk cannot push. */
export interface QueuedAsk {
  id: string
  text: string
  cmd: string | null
}

/** The refusal of an Errand with no command beside a request the same lead queued: the verb to use instead. */
export function refuseQueuedAsk(queued: readonly QueuedAsk[]): string {
  const [first] = queued
  const shown = first?.cmd ? ` (\`${first.cmd.slice(0, 160)}\`)` : ''
  return `you queued ask-human request ${first?.id ?? '?'}${shown}, and an Errand with no command beside it cannot be pushed to the MacBook when the owner is back. Raise the Errand with the command and the host: \`factory errand raise <id> --attempt <n> --summary "..." --tried "..." --cmd '<the command he runs>' --host macbook\`, retire the queued request (\`ask-human.sh resolve ${first?.id ?? '<id>'} --as superseded --note "raised as an Errand"\`) and queue no second request beside an Errand. Nothing was raised.`
}

/** Failed calls of the screen before the Errand reaches the owner unscreened; the wait between them. */
export const ERRAND_SCREEN_MAX_TRIES = WORKFLOWS.errandScreen.retry.tries
export const ERRAND_SCREEN_BACKOFF_MS = WORKFLOWS.errandScreen.retry.backoffMs

const REASON_MAX = 300

/** Commands a token can run: the first word of a code span, a fenced block line or a `$ ` line. */
const COMMAND_WORDS: readonly string[] = [
  'gh',
  'git',
  'curl',
  'wget',
  'op',
  'secrets-run',
  'factory',
  'agw',
  'rd',
  'make',
  'bun',
  'npm',
  'npx',
  'ssh',
  'scp',
  'rsync',
  'docker',
  'psql',
  'kubectl',
  'tailscale',
  'launchctl',
  'systemctl',
]

/**
 * Words that ask for his click, his answer or his eyes without naming a device or a portal. They only keep an Errand from this
 * rule: a need is never read from them (`needByRule` reads `namesPhysical`), so the need routing stays as it was.
 */
const ASKS_HIM = /\b(?:press|dialog|permission prompt|approve|watch|laptop|sim)\b/

const TURN_AWAY_BY_RULE =
  "That is a command a token can run: run it yourself (secrets-run for credentials, gh for GitHub), and raise an Errand only for a person's hands. Never the mini's sudo password: it is MacBook-only, so a root step is an Errand with --cmd and --host macbook."

/** The command lines of the text: inline-code spans, fenced-block lines and `$ ` lines, each trimmed. */
function commandLines(text: string): string[] {
  const lines: string[] = []
  for (const span of text.matchAll(/`([^`\n]+)`/g)) lines.push((span[1] ?? '').trim())
  let fenced = false
  for (const line of text.split('\n')) {
    if (line.trim().startsWith('```')) {
      fenced = !fenced
      continue
    }
    const shell = /^\s*\$ (.+)$/.exec(line)
    if (shell) lines.push((shell[1] ?? '').trim())
    else if (fenced) lines.push(line.trim())
  }
  return lines
}

/**
 * The deterministic first look: an Errand that is only a command a token can run is turned away before any model is
 * asked. Conservative on purpose: a word that names a person's hands (`namesPhysical`), a secret only he has or a place for
 * his hands (`hostOf`) keeps it, and a false positive only bounces a note to the lead.
 */
export function screenByRule(input: ErrandInput): { verdict: 'turn_away'; reason: string } | null {
  const text = `${input.summary}\n${input.detail ?? ''}`.toLowerCase()
  if (namesPhysical(text) || namesSecret(text) || hostOf(text) !== 'any' || ASKS_HIM.test(text)) return null
  const named = commandLines(text).some((line) => {
    const first = line.split(/\s+/)[0] ?? ''
    return COMMAND_WORDS.includes(first)
  })
  return named ? { verdict: 'turn_away', reason: TURN_AWAY_BY_RULE } : null
}

/**
 * An Errand whose shape settles what it needs, so no model is asked and no token is offered the work: a command for the
 * mini that asks only his yes (`approval`), or a step on his MacBook that names a secret only he has (1Password, a biometric,
 * the mini's sudo password, which is MacBook-only: `dotfiles/docs/global-reference.md` §Sudo on a server; the screen model does
 * not know that policy and would turn it away with a note that points at the password). Decided by the shape (a command, its
 * host, the words), not by the lead's wording; null leaves the rest to the screen. A ruleset or branch-protection write (`isRuleWrite`)
 * is the owner's hand too: the lead's review-bypass hook reserves it, so it reaches him as a place.
 */
export function screenByNeed(input: ErrandInput & { command: string | null; host: Host | null }): {
  need: Need
  note: string
} | null {
  if (input.command === null) return null
  const need = needByRule(input)
  if (need === 'approval')
    return { need, note: "an approval: only the owner's yes is missing, and its command runs on the mini" }
  if (need === 'secret' && input.host === 'macbook')
    return {
      need,
      note: "a step only the owner can take: it names a secret (1Password, a biometric, the mini's sudo password) on his MacBook",
    }
  if (isRuleWrite(input.command))
    return {
      need: 'place',
      note: "a ruleset or branch-protection write: the lead's review-bypass hook reserves it for the owner's own hand, so it is his to run on his MacBook",
    }
  return null
}

/** A pull request or merge request named in the text: its URL, else `#<number>` after the words that name one. */
const PR_URL = /https?:\/\/[^\s)>\]"'`]+\/(?:pull|-\/merge_requests)\/\d+/i
const PR_NUMBER = /\b(?:pr|pull request|mr|merge request)\s*#?(\d+)\b|\bpull\/(\d+)\b/i
/** What the Errand asks of the owner about it: approve it, merge it (an admin merge), or bypass the review rule. */
const REVIEW_ASK =
  /\bapprov(?:e|es|ed|al|ing)\b|\badmin[- ]?merge|\bbypass(?:ing)?\b|\bmerge\b|\bsquash\b|\bsign[- ]?off\b|\blgtm\b|\brequired review|\breview rule/

/**
 * A pull request's review is the reviewer's, not the owner's. An Errand that asks the owner to approve or merge a named pull
 * request, or to bypass its review rule, is turned back (the burn-in of 2026-11-13: the owner was asked to approve his own
 * work account's pull request in a work repo, which GitHub refuses, and to bypass the team's review). The Issue waits on the
 * pull request instead: the `reviews` loop wakes it when the reviewer acts. The ask is the summary: a detail that only names a
 * pull request as the step after the owner's ("only then merge PR 335") is context, so a portal setting that precedes a merge
 * still reaches him. Null when the text names no pull request or the summary asks for something else; a text with no number is left to the screen and the lead brief (`factory issue defer --review`).
 */
export function screenByReview(input: ErrandInput): { review: string; reason: string } | null {
  const text = `${input.summary}\n${input.detail ?? ''}`
  if (!REVIEW_ASK.test(input.summary.toLowerCase())) return null
  const url = PR_URL.exec(text)?.[0]
  const number = PR_NUMBER.exec(text)
  const review = url ?? (number ? `#${number[1] ?? number[2]}` : null)
  if (review === null) return null
  return {
    review,
    reason: `A pull request's review is a reviewer's, not the owner's: he cannot approve a pull request his own account opened, and a review rule is never bypassed, so this is not a person's hands. The Issue now waits on the review of ${review}: the factory polls it every 15 minutes and tells you when it is approved, gets changes requested or a new review comment, merges or closes. Next time use \`factory issue defer --review <url>\` instead of an Errand.`,
  }
}

/**
 * Words that put what the owner would do after something that has not happened: a next build or release, a build that will
 * start, an event that must land first, a time "at the earliest". An Errand reaches him only when he can do it at that moment
 * (the owner's complaint of 2026-12-17: a TestFlight tap raised hours before the build). A false positive only bounces a
 * note to the lead, who defers the Issue to the event and raises the Errand after it.
 */
const NOT_YET: readonly RegExp[] = [
  /\b(?:next|upcoming)\s+(?:\w+\s+){0,2}?(?:build|release|version|deploy(?:ment)?)\b/,
  /\b(?:when|once|after|until|as soon as)\b[^\n.]{0,60}\b(?:builds?|releases?|deploy(?:ment)?s?|workflow|run|pipeline|ci|upload)\b[^\n.]{0,40}\b(?:finish(?:es)?|completes?|lands?|arrives?|is (?:done|ready|built|released|deployed|available|live|out|processed)|has (?:finished|landed|shipped|arrived))\b/,
  /\bat the earliest\b|\bnot yet (?:built|released|available|live|deployed|uploaded|there|out)\b|\bdoes(?: not|n't) exist yet\b/,
]

/** A reaction: he is asked to tap, answer or approve something that reaches him (a notification, an ASK, a question, a prompt). */
const REACTS =
  /\b(?:tap|taps|answer|answers|approve|approves|accept|reply|respond|confirm|dismiss|allow|press|react)\b[^\n.]{0,80}\b(?:notifications?|pushes|push messages?|asks?|prompts?|questions?|dialogs?|alerts?|banners?)\b|\b(?:notifications?|pushes|push messages?|asks?|prompts?|questions?|dialogs?|alerts?|banners?)\b[^\n.]{0,60}\b(?:tap|answer|approve|accept|reply|respond|confirm|dismiss|allow|press)\b/

/** What a reaction Errand says about the thing it reacts to: it has not reached him (the notification is not there yet). */
const NOT_THERE_YET =
  /\b(?:not yet|has not|have not|hasn't|haven't|is not|isn't|are not|aren't|not)\s+(?:been\s+)?(?:sent|arrived|shown|pushed|raised|delivered|there|here|visible|appeared|fired|posted)\b[^\n.]{0,20}\byet\b|\bnot (?:there|here|sent|arrived|visible|raised|pushed) yet\b|\b(?:once|when|as soon as|after)\b[^\n.]{0,40}\b(?:arrives?|appears?|shows? up|pops? up|is (?:sent|pushed|raised|delivered|posted))\b/

/** The thing he reacts to is said to be coming: a will-arrive beside it. A prompt already on screen is no wait. */
const WILL_ARRIVE =
  /\b(?:is|are) (?:coming|being (?:sent|pushed|raised)|on (?:its|their) way)\b|\b(?:the lead|it|he|she|we|they) (?:sends?|pushes|raises?|posts?) (?:it|them|that|the (?:notification|ask|question|prompt))\b|\b(?:will|would|should|is going to|are going to|is about to|are about to|shall)\s+(?:soon\s+|then\s+|only\s+)?(?:arrive|appear|show(?: up)?|pop up|come in|send|raise|push|post|be (?:sent|pushed|raised|delivered|posted|shown)|land|fire|reach (?:you|him|the owner|the phone))\b/

/** The words of what his own tap causes. */
const OWN_TAP =
  /\b(?:once|after|when|as soon as) (?:you|he|the owner) (?:tap|taps|tapped|approve|approves|approved|press|presses|pressed|answer|answers|answered|accept|accepts|accepted|confirm|confirms|confirmed|allow|allows|allowed|click|clicks) (?:it|this|that|them)\b/g

/** What says the thing is already in front of him: a will-arrive for another one beside it is then no wait. */
const ALREADY_THERE =
  /\b(?:already|currently|right now|now)\s+(?:on (?:the )?(?:screen|lock screen|phone|iphone)|showing|shown|visible|waiting|open|pending|there|on his)\b|\bis (?:showing|waiting|visible|open) (?:on|in)\b|\bon screen\b/

/** One clause says the thing he reacts to has not reached him. His own act ("once you tap") is cut out first, so what his tap causes is no wait while a will-arrive beside it still is; a clause that puts it already on screen is no wait. */
function thingIsComing(clause: string): boolean {
  const rest = clause.replace(OWN_TAP, ' ')
  return NOT_THERE_YET.test(rest) || (WILL_ARRIVE.test(rest) && !ALREADY_THERE.test(rest))
}

/** What a build, release or run is said to do next: a wait, unless the words are about what his own tap causes. */
const WILL_HAPPEN =
  /\b(?:builds?|releases?|deploy(?:ment)?s?|uploads?|runs?)\b[^\n.]{0,30}\b(?:will|would|is going to|is about to)\s+(?:only\s+)?(?:start|begin|be (?:built|released|available|live|deployed|uploaded|processed)|arrive|land)\b/

/** What the lead is told, whichever place turned the Errand back; within the stored reason's 300 characters. */
const NOT_YET_REASON =
  'Not doable yet: its words name a build, release, time or notification that has not come. He gets an Errand only when he can act now. `factory issue defer` until it has happened (`--until`, `--after`, `--gate`), then raise it with the thing he reacts to already there.'

/** The words of his own act: a "will start" beside them describes what his tap causes, not a wait. */
const HIS_OWN_ACT = /\bapprov(?:e|al)\b|\b(?:once|after|when) (?:you|he|the owner)\b/

/**
 * An Errand whose own words say it cannot be done yet: it names a next build, a release that has not landed, a time at the
 * earliest, or it asks him to react (tap, answer, approve) to a notification, ask or question that is said to arrive later.
 * Null when it names none.
 */
export function screenByFuture(input: ErrandInput): { verdict: 'turn_away'; reason: string } | null {
  const text = `${input.summary}\n${input.detail ?? ''}`.toLowerCase()
  const waits =
    NOT_YET.some((pattern) => pattern.test(text)) ||
    (!HIS_OWN_ACT.test(text) && WILL_HAPPEN.test(text)) ||
    (REACTS.test(text) && text.split(/[;\n]|\.(?=\s|$)/).some(thingIsComing))
  return waits ? { verdict: 'turn_away', reason: NOT_YET_REASON } : null
}

/** The raise-time form of `screenByFuture`: the refusal, with the same route, before an Issue waits. */
export function refuseNotYet(input: ErrandInput): string | null {
  const turned = screenByFuture(input)
  return turned === null ? null : `${turned.reason} Nothing was raised.`
}

/**
 * The Errand as the screen is shown it: its own words, and the command, the machine and the need as fields of their own
 * (`ErrandScreenRequest`). `detail` is the Errand's own unless a recheck puts its events beside it. The machine is the one
 * the command runs on: the MacBook, or the mini for an approval, whose command the server runs there on the owner's yes.
 */
export function errandScreenFields(
  errand: {
    id: string
    summary: string
    detail: string | null
    command: string | null
    host: Host | null
    need: Need | null
  },
  detail: string | null = errand.detail,
): ErrandScreenRequest['errand'] {
  return {
    id: errand.id,
    summary: errand.summary,
    detail,
    command: errand.command,
    host:
      errand.command !== null && isApprovalCommand(errand.command)
        ? 'mini'
        : errand.host === 'macbook'
          ? 'macbook'
          : null,
    need: errand.need,
  }
}

export type ErrandScreenChecked =
  | { action: 'pass'; note: string }
  | { action: 'turn_away'; reason: string }
  /** an answer that cannot be acted on: counted as a failed call */
  | { action: 'refused'; why: string }

/** The answer is held to its shape before anything is done: a turn-away needs a reason the lead can act on. */
export function checkErrandScreen(answer: ErrandScreenAnswer): ErrandScreenChecked {
  const reason = answer.reason.trim().slice(0, REASON_MAX)
  if (answer.verdict === 'pass') return { action: 'pass', note: reason }
  if (answer.verdict === 'turn_away' && reason !== '') return { action: 'turn_away', reason }
  return { action: 'refused', why: 'a turn-away without a reason' }
}
