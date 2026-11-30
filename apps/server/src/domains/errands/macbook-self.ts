import type { Host } from '../../kernel/hands.ts'
import { MACBOOK_FORMS, type MacbookClass, macbookFormOf, macbookVerbOf, namesPhysical, namesSecret } from './need.ts'
import { readShellLine } from './shell-line.ts'

/**
 * A file move or a read-only collection on the MacBook is the mini's own work: `macbook-file` carries a file under a read
 * root, and the gate runs an auto-run form with no dialog (22 Errands of the 14 days to 2026-11-27 asked the owner to run
 * one). The refusal says which way. What the gate itself turned down is a real Errand: the server knows neither the read
 * roots nor the grants, so the gate's quoted answer is the proof.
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
 * The gate's own refusals, quoted: `macbook-file`'s `reason: outside` and `reason: notgranted`, `auto-run refused:
 * nomatch|notgranted` (the gate script in `dotfiles/scripts`, `scripts/lib/macbook-file-serve.py`), or the same in words.
 */
const GATE_REFUSED =
  /\bnot below a read root\b|\boutside the read roots?\b|\breason: (?:outside|notgranted)\b|\bauto-run refused: (?:nomatch|notgranted|killswitch)\b|\bnot a class\b|\bnot granted\b|\bhas not granted\b/i

const FILE_COMMANDS: readonly string[] = ['rsync', 'scp', 'cp', 'find', 'ls', 'cat', 'tail']
/** What `find -exec` may run and still only read or carry. */
const FIND_RUNS: readonly string[] = ['rsync', 'scp', 'cp', 'ls', 'cat', 'tail']
/** Options whose value is the next word, per command, so it is not read as a path. */
const VALUE_FLAGS: Readonly<Record<string, readonly string[]>> = {
  rsync: ['-e', '--rsh', '--exclude', '--include'],
  scp: ['-P', '-i', '-o', '-F', '-l'],
  tail: ['-n', '-c'],
}

function operandsOf(name: string, args: readonly string[]): string[] {
  const out: string[] = []
  for (let at = 0; at < args.length; at++) {
    const arg = args[at] ?? ''
    if (VALUE_FLAGS[name]?.includes(arg)) at++
    else if (!arg.startsWith('-')) out.push(arg)
  }
  return out
}

/** A word as a shell argument; with `expand`, a leading `~/` stays outside the quotes for the mini's shell to expand. */
function quoted(path: string, expand = false): string {
  if (/^[A-Za-z0-9._~/@+=,-]+$/.test(path)) return path
  const home = expand && path.startsWith('~/') ? '~/' : ''
  return `${home}'${path.slice(home.length).replaceAll("'", "'\\''")}'`
}

/** `[user@]host:path`; a path on the MacBook has no colon before its first slash. */
const REMOTE = /^(?:[\w.-]+@)?([\w.-]+):(.*)$/

const onMini = (path: string): string => (path === '' ? '~' : /^[/~]/.test(path) ? path : `~/${path}`)

const INBOX = /^(?:~|\$HOME|\/Users\/[^/]+)\/Inbox\/mini(?:\/(.*))?$/

function putForm(sources: readonly string[], target: string): string {
  const inbox = INBOX.exec(target)
  const into = inbox?.[1]?.replace(/\/$/, '') ?? ''
  const files = sources.map((source) => quoted(source, true)).join(' ')
  return `macbook-file put ${files}${into === '' ? '' : ` --into ${quoted(into)}`}`
}

/** `macbook-file get` copies into a folder: a destination that names a file (it ends in an extension) is its folder. */
const folderOf = (path: string): string => path.replace(/\/[^/]*[^/.]\.[A-Za-z0-9]+$/, '') || '/'

const getForm = (path: string, into = '<a folder on the mini>'): string => `macbook-file get ${quoted(path)} ${into}`

/** rsync, scp or cp as `macbook-file` says it, or null when it is more than a carry between the MacBook and the mini. */
function transferForms(name: string, args: readonly string[]): string[] | null {
  if (args.some((arg) => /^--(?:delete|remove-source-files|remove-sent-files)/.test(arg))) return null
  const ends = operandsOf(name, args).map((operand) => {
    const remote = name === 'cp' ? null : REMOTE.exec(operand)
    return remote ? { host: remote[1] ?? '', path: remote[2] ?? '' } : { host: null, path: operand }
  })
  if (ends.some((end) => end.host !== null && end.host !== 'mini')) return null
  const target = ends.pop()
  if (!target || ends.length === 0) return null
  const fromMini = ends.filter((source) => source.host !== null)
  if (fromMini.length > 0) {
    if (target.host !== null || fromMini.length !== ends.length) return null
    const files = ends.map((source) => onMini(source.path))
    return [putForm(files, target.path)]
  }
  if (target.host !== null) {
    const folder = quoted(folderOf(onMini(target.path)), true)
    return ends.map((source) => getForm(source.path, folder))
  }
  // a copy within the MacBook: fetched, and put back into the inbox
  return [...ends.map((source) => getForm(source.path)), putForm(['<the fetched file>'], target.path)]
}

function findForms(args: readonly string[]): string[] | null {
  if (args.some((arg) => /^-(?:delete|ok|okdir|execdir|fprint0?|fprintf|fls)$/.test(arg))) return null
  const first = args.findIndex((arg) => /^[-!(]/.test(arg))
  const paths = args.slice(0, first < 0 ? args.length : first)
  if (paths.length === 0) return null
  const valueOf = (flag: string): string | undefined => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined)
  const depth = Math.min(5, Math.max(1, Number(valueOf('-maxdepth') ?? 5) || 1))
  const minutes = /^-(\d+)$/.exec(valueOf('-mmin') ?? '')?.[1]
  const days = /^-(\d+)$/.exec(valueOf('-mtime') ?? '')?.[1]
  const newer = minutes ?? (days === undefined ? undefined : String(Number(days) * 1440))
  const since = newer === undefined ? '' : ` --newer ${newer}`
  const forms = paths.map((path) => `macbook-file ls ${quoted(path)} --depth ${depth}${since}`)
  for (let at = args.indexOf('-exec'); at >= 0; at = args.indexOf('-exec', at + 1)) {
    const run = args[at + 1] ?? ''
    if (!FIND_RUNS.includes(run)) return null
    if (run !== 'rsync' && run !== 'scp' && run !== 'cp') continue
    const end = args.findIndex((arg, index) => index > at && (arg === ';' || arg === '+'))
    const operands = args.slice(at + 2, end < 0 ? args.length : end)
    const carried = transferForms(run, operands)
    if (carried === null) return null
    forms.push(...carried.map((line) => line.replace(/'\{\}'|\{\}/g, '<each file found>')))
  }
  return forms
}

/** One command of the file class as `macbook-file` says it, or null when it is not one. */
function fileForms(name: string, args: readonly string[]): string[] | null {
  if (!FILE_COMMANDS.includes(name)) return null
  if (name === 'find') return findForms(args)
  if (name === 'rsync' || name === 'scp' || name === 'cp') return transferForms(name, args)
  const paths = operandsOf(name, args).filter((path) => !/^\d+$/.test(path))
  if (paths.length === 0) return null
  return paths.map((path) => (name === 'ls' ? `macbook-file ls ${quoted(path)}` : getForm(path)))
}

const CHECKOUT = /^(?:~|\$HOME|\/Users\/[^/]+)\/SourceRoot\/[^/]+\/?$/

type Step =
  | { kind: 'noise' | 'cd' | 'pull' | 'sync' | 'proof' | 'open' | 'version' }
  | { kind: 'file'; forms: string[]; log: boolean }

/** `git pull` and the two make targets of a checkout under `~/SourceRoot`. */
function checkoutStep(name: string, args: readonly string[]): Step | null {
  const dir = args[0] === '-C' ? (args[1] ?? '') : null
  if (dir !== null && !CHECKOUT.test(dir)) return null
  const [verb = '', ...rest] = args.slice(dir === null ? 0 : 2)
  if (name === 'git')
    return verb === 'pull' && rest.every((flag) => /^(?:--ff-only|--rebase|-q|--quiet)$/.test(flag))
      ? { kind: 'pull' }
      : null
  if (rest.length > 0) return null
  return verb === 'macbook-sync' ? { kind: 'sync' } : verb === 'macbook-proof' ? { kind: 'proof' } : null
}

/** What one simple command does, as far as a class covers it; null when none does. */
function stepOf([name = '', ...args]: readonly string[]): Step | null {
  if (name === 'echo' || name === 'true') return { kind: 'noise' }
  if (args.length === 1 && args[0] === '--version') return { kind: 'version' }
  if (name === 'cd') return args.length === 1 && CHECKOUT.test(args[0] ?? '') ? { kind: 'cd' } : null
  if (name === 'git' || name === 'make') return checkoutStep(name, args)
  if (name === 'open') {
    const urls = args.filter((arg, at) => arg !== '-g' && arg !== '-a' && args[at - 1] !== '-a')
    return urls.length > 0 && urls.every((url) => url.startsWith('https://')) ? { kind: 'open' } : null
  }
  const forms = fileForms(name, args)
  return forms && { kind: 'file', forms, log: name !== 'find' && args.some((arg) => arg.includes('/Library/Logs/')) }
}

type Covered = { class: 'file'; forms: string[] } | { class: MacbookClass }

/** The class that covers a freely written command: every step of it is that class's, or says nothing. */
function coveredBy(command: string): Covered | null {
  const read = readShellLine(command)?.map(stepOf)
  if (!read) return null
  const steps = read.filter((step) => step !== null)
  if (steps.length !== read.length) return null
  const done = steps.filter((step) => step.kind !== 'noise' && step.kind !== 'cd')
  if (done.length === 0) return null
  const only = (...kinds: Step['kind'][]): boolean => done.every((step) => kinds.includes(step.kind))
  const has = (kind: Step['kind']): boolean => done.some((step) => step.kind === kind)
  if (only('open')) return { class: 'open-login' }
  if (only('pull', 'sync', 'proof')) return { class: has('proof') ? 'repo-proof' : 'repo-sync' }
  if (!only('file', 'version')) return null
  // a version read, or a log (below no read root), is a collection; anything else is a file to carry
  if (has('version') || done.some((step) => step.kind === 'file' && step.log)) return { class: 'collect' }
  return { class: 'file', forms: done.flatMap((step) => (step.kind === 'file' ? step.forms : [])) }
}

const formsOf = (wanted: MacbookClass): string =>
  MACBOOK_FORMS.filter((row) => row.class === wanted)
    .map((row) => `\`${row.form}\``)
    .join(', ')

const LISTED = '`ask-human.sh help` lists the forms (dotfiles `config/macbook-auto-classes.tsv`)'

/**
 * An Errand or a request for a file or a collection the mini does itself, answered with the way to do it; null when it is a
 * person's: a secret, sudo, a device step or a login, a command no class covers, or one the gate's quoted answer refused.
 * `standalone`: a request, where an exact auto-run form passes, because posting it is how the form runs with no dialog; a
 * lead's raise of one would wait on the owner instead.
 */
export function refuseMacbookSelf(input: MacbookSelfInput, standalone: boolean): string | null {
  const { command, host } = input
  if (command === null || (host !== null && host !== 'macbook' && host !== 'any')) return null
  const words = `${input.summary}\n${input.detail ?? ''}`
  if (namesSecret(`${words}\n${command}`) || namesPhysical(words) || /\bsudo\b/.test(command)) return null
  if (GATE_REFUSED.test(input.tried ?? words)) return null
  // the factory runs this one itself, with no dialog (`verbFor`)
  if (macbookVerbOf(command, host) !== null) return null
  const quote = standalone ? "in the request's text" : 'under `--tried`'
  const unless = `Ask the owner only if the gate itself refuses (outside the read roots, not a class, not granted), and quote its answer ${quote}. Nothing was raised.`
  const form = macbookFormOf(command)
  if (form !== null) {
    if (standalone) return null
    return `that command is an auto-run form of the class \`${form}\`, which runs with no dialog: run it yourself, \`ask-human.sh ask '<what it is for>' --cmd '<the same command>'\` (a file under a read root is \`macbook-file ls|get|put\`). ${unless}`
  }
  const covered = coveredBy(command)
  if (covered === null) return null
  if (covered.class === 'file') {
    const ways = covered.forms.map((line) => `\`${line}\``).join('; ')
    const puts = covered.forms.some((line) => line.startsWith('macbook-file put'))
    const inbox = puts ? '; a put lands in ~/Inbox/mini, the one MacBook folder the mini writes' : ''
    return `a file the mini can carry is not the owner's work, and needs no dialog: ${ways} (\`macbook-file --help\`${inbox}). ${unless}`
  }
  return `a command the class \`${covered.class}\` covers is not written freely: write it as ${formsOf(covered.class)} and run it with \`ask-human.sh ask '<what it is for>' --cmd '<the form>'\`, with no dialog; ${LISTED}. ${unless}`
}
