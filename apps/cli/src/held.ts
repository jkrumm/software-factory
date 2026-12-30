import { EXIT, type Notice } from './exit.ts'

/** What stops a waiting call from outside. */
const SIGNALS = ['SIGTERM', 'SIGINT'] as const

interface HeldLine {
  text: string
  /** what the answer must carry of it; empty: the line says nothing the caller must act on once the call succeeded */
  notices: readonly Notice[]
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The stderr lines of a call that asked for JSON, kept until its end is known. Agents read both streams as one, so a line
 * beside the JSON makes the answer unparseable. A success drops the lines nobody must act on and carries the notices in
 * its object (`into`); a failure, or a signal while the call waits, writes every line.
 */
export class HeldLines {
  private lines: HeldLine[] = []
  private listening = false

  constructor(private readonly err: (text: string) => void) {}

  add(text: string, notices: readonly Notice[] = []): void {
    this.lines.push({ text, notices })
    if (this.listening) return
    this.listening = true
    for (const signal of SIGNALS) process.on(signal, this.onSignal)
  }

  /** The answer with the held notices as its key `notices`; one that is no object stays as it is, and they go to stderr. */
  into(value: unknown): unknown {
    const notices = this.lines.flatMap((line) => line.notices)
    if (notices.length === 0 || !isObject(value)) return value
    this.lines = this.lines.filter((line) => line.notices.length === 0)
    return { ...value, notices }
  }

  /** Every line still held, in the order it was said. */
  write(): void {
    for (const line of this.lines) this.err(line.text)
    this.lines = []
  }

  /** The end of the call: a success leaves only the notices its answer could not carry. */
  end(exitCode: number): void {
    this.stopListening()
    if (exitCode === EXIT.ok) this.lines = this.lines.filter((line) => line.notices.length > 0)
    this.write()
  }

  private stopListening(): void {
    for (const signal of SIGNALS) process.off(signal, this.onSignal)
    this.listening = false
  }

  /** Writes what is held, then lets the signal end the process as it would have without a handler. */
  private readonly onSignal = (signal: NodeJS.Signals): void => {
    this.stopListening()
    this.write()
    process.stderr.write('', () => process.kill(process.pid, signal))
  }
}

/** Where a command's messages go: `held` is there while a call that asked for JSON runs. */
export interface MessageSink {
  err(text: string): void
  held?: HeldLines
}

/** Says a line that matters only while the call runs, or when it fails: a wait, an alias, a corrected flag of a read. */
export function sayInPassing(io: MessageSink, text: string): void {
  if (io.held) io.held.add(text)
  else io.err(text)
}

/** Says a line the caller must read beside the answer. */
export function sayNotice(io: MessageSink, text: string): void {
  if (io.held) io.held.add(text, noticesIn(text))
  else io.err(text)
}

/** The notices of a text: `noticeLine`s, which may follow each other without a newline, and the plain words of a server's. */
function noticesIn(text: string): Notice[] {
  // inside a JSON string the quotes are escaped, so this start is never part of a message of a notice line
  return text
    .split(/(?=\{"notice":)/)
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .map((part) => noticeOf(part) ?? { kind: 'correction', message: part, fix: '' })
}

function noticeOf(part: string): Notice | undefined {
  if (!part.startsWith('{"notice":')) return undefined
  try {
    return (JSON.parse(part) as { notice: Notice }).notice
  } catch {
    return undefined
  }
}

/** Whether the command line itself asks for JSON (`--format json`, `--json`): a default is not asked for. */
export function asksForJson(argv: readonly string[]): boolean {
  const end = argv.indexOf('--')
  const own = end === -1 ? argv : argv.slice(0, end)
  const formats = own.flatMap((word, i) =>
    word === '--format' ? [own[i + 1]] : word.startsWith('--format=') ? [word.slice('--format='.length)] : [],
  )
  return formats.length > 0 ? formats.at(-1) === 'json' : own.includes('--json')
}
