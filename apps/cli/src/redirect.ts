import { closeSync, openSync, writeSync } from 'node:fs'
import { resolve } from 'node:path'

/**
 * The redirect of a shell line that runs off the mini. The test-slot hook wraps what an agent typed as
 * `<shell> -c '<command> > <file> 2>&1'`: on a step host the file would be written there and never come back, and a target
 * outside the worktree kept the whole step home. So a redirect of the whole command is taken off the line and done here, from
 * the output that streams back.
 */

export interface Redirect {
  /** where stdout goes, as the line names it; null: nowhere else (`2>&1` alone) */
  file: string | null
  append: boolean
  /** stderr goes where stdout goes */
  merged: boolean
}

export interface SplitRedirect {
  /** the command without the redirect taken off */
  command: string[]
  redirect: Redirect | null
  /** an absolute file the line still redirects to and that is not done here: the step stays on the mini */
  kept: string | null
}

const SHELL = /^(?:\S*\/)?(?:ba|z|da)?sh$/

/** A target that needs no shell to read: quoted text without expansion, and plain characters. */
const TARGET = String.raw`(?:'[^']*'|"[^"$\x60\\]*"|[\w@%+=:,./-])+`

/** What may follow the command: `> f`, `>> f`, `&> f`, each with `2>&1`, or `2>&1` alone. */
const TAIL = new RegExp(String.raw`^(?:(1?>>?|&>>?)\s*(${TARGET})(\s+2>&1)?|(2>&1))\s*$`)

/**
 * The unquoted structure of a shell line: where its first redirect of output starts, and whether it is one simple command
 * (no list, pipe, subshell, substitution, heredoc or comment, where a redirect is of one part only).
 */
function scan(line: string): { simple: boolean; redirects: number[] } {
  const redirects: number[] = []
  let simple = true
  let quote: string | null = null
  for (let i = 0; i < line.length; i++) {
    const c = line[i] ?? ''
    if (quote !== null) {
      if (c === '\\' && quote === '"') i++
      else if (c === quote) quote = null
      continue
    }
    if (c === '\\') i++
    else if (c === "'" || c === '"') quote = c
    else if (c === '>') {
      redirects.push(i)
      // `>>`, `>&` and `>|` are one operator
      if ('>&|'.includes(line[i + 1] ?? ' ')) i++
    } else if (c === '&' && line[i + 1] === '>') continue
    else if (';|&\n()`'.includes(c)) simple = false
    else if (c === '<' && line[i + 1] === '<') simple = false
    else if (c === '#' && /\s/.test(line[i - 1] ?? ' ')) simple = false
  }
  return { simple: simple && quote === null, redirects }
}

const unquoted = (word: string): string => word.replaceAll(/['"]/g, '')

/** The first absolute file, `/dev/` aside, that a redirect at one of these places writes. */
const absoluteTarget = (line: string, redirects: readonly number[]): string | null => {
  for (const at of redirects) {
    const target = unquoted(/^>[>|]?\s*([^\s;|&()<>]*)/.exec(line.slice(at))?.[1] ?? '')
    if (target.startsWith('/') && !target.startsWith('/dev/')) return target
  }
  return null
}

/** The redirect of the whole command taken off a `<shell> -c <line>` command; any other command as it is. */
export function splitRedirect(command: readonly string[]): SplitRedirect {
  const whole = { command: [...command], redirect: null, kept: null }
  const flag = command.findIndex((word, i) => /^-l?c$/.test(word) && SHELL.test(command[i - 1] ?? ''))
  const line = command[flag + 1]
  if (flag === -1 || line === undefined || flag + 2 !== command.length) return whole
  const { simple, redirects } = scan(line)
  const [first] = redirects
  if (first === undefined) return whole
  // the operator's own start: `2>&1`, `1> f` and `&> f` begin a character before the `>`
  const start = /(^|\s)[12&]$/.test(line.slice(0, first)) ? first - 1 : first
  const tail = simple ? TAIL.exec(line.slice(start)) : null
  const before = line.slice(0, start).trimEnd()
  if (tail === null || before === '') return { ...whole, kept: absoluteTarget(line, redirects) }
  const [, operator = '', target, merged, alone] = tail
  const redirect: Redirect =
    alone === undefined
      ? {
          file: unquoted(target ?? ''),
          append: operator.endsWith('>>'),
          merged: merged !== undefined || operator.startsWith('&'),
        }
      : { file: null, append: false, merged: true }
  if (redirect.file?.startsWith('/dev/') && redirect.file !== '/dev/null') return whole
  return { command: [...command.slice(0, flag + 1), before], redirect, kept: null }
}

/** Where the output of a run off the mini goes: this process's own, or the redirect's file. */
export function openSinks(
  redirect: Redirect | null,
  cwd: string,
  err: (line: string) => void,
): { out: (chunk: Uint8Array) => void; err: (chunk: Uint8Array) => void; close: () => void } {
  const stdout = (chunk: Uint8Array): void => void process.stdout.write(chunk)
  const stderr = (chunk: Uint8Array): void => void process.stderr.write(chunk)
  let fd: number | null = null
  if (redirect !== null && redirect.file !== null) {
    try {
      fd = openSync(resolve(cwd, redirect.file), redirect.append ? 'a' : 'w')
    } catch (error) {
      err(
        `factory: cannot write ${redirect.file} (${error instanceof Error ? error.message : String(error)}); the output follows here\n`,
      )
    }
  }
  let open = fd !== null
  const toFile = (chunk: Uint8Array): void => {
    if (open && fd !== null) writeSync(fd, chunk)
  }
  const out = fd === null ? stdout : toFile
  return {
    out,
    err: redirect?.merged === true ? out : stderr,
    close: () => {
      if (!open || fd === null) return
      open = false
      closeSync(fd)
    },
  }
}
