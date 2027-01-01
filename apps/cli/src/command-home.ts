/**
 * What a command's own words say about where it runs, for the step a shell line was wrapped into whole: the test-slot
 * hook gives `sh -c '<line>'`, and neither a variable set inside that line nor what it does to the repository reaches
 * `factory slot run` any other way.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { z } from 'zod'

/** Settings that keep a call on the mini. */
const KEEPS_HOME = new Set(['FACTORY_SLOT_REMOTE=0', 'FACTORY_SLOT_HOST=mini'])

/**
 * The git commands that only read. Every other one counts as changing the repository: a list of those that write is never
 * complete, and a read that is missing here costs a run on the mini.
 */
const GIT_READS = new Set(
  'blame cat-file check-attr check-ignore count-objects describe diff diff-files diff-index diff-tree for-each-ref grep help log ls-files ls-tree merge-base name-rev rev-list rev-parse shortlog show show-ref status var version'.split(
    ' ',
  ),
)

/** git's own options that take the next word as their value. */
const GIT_VALUE_OPTIONS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path'])

/**
 * The git command among these words that is not a read, or null. Any word that is git counts, not only one in command
 * position: any program may run the next word, and a line that only quotes a commit costs a run on the mini, where a
 * missed one loses work. A directory named git is no program.
 */
function gitWrite(words: readonly string[]): string | null {
  for (const [at, word] of words.entries()) {
    if (word !== 'git' && !word.endsWith('bin/git')) continue
    let next = at + 1
    while (words[next]?.startsWith('-')) next += GIT_VALUE_OPTIONS.has(words[next] ?? '') ? 2 : 1
    const verb = words[next]
    if (verb !== undefined && !GIT_READS.has(verb)) return verb
  }
  return null
}

/**
 * Why the command's words keep it on the mini, or null. A step host has a repository of its own: a commit or a rebase
 * there never comes back, and only the files it changed would be copied over the worktree.
 */
export function keptByWords(command: readonly string[]): string | null {
  // one list for the words of the command and of the shell lines in them: quotes and shell punctuation taken off
  const words = command
    .join(' ')
    .replace(/['"\\]/g, '')
    .split(/[\s;&|(){}<>!`]+/)
  const set = words.find((word) => KEEPS_HOME.has(word))
  if (set !== undefined) return `the command sets ${set}`
  const verb = gitWrite(words)
  return verb === null ? null : `the command runs \`git ${verb}\`, and what git does on a step host does not come back`
}

const LINE_WORDS = /[\s;&|(){}<>!`=]+/
const PLAYWRIGHT = /(^|\/)playwright(@[\w.^~-]+)?$/
const PACKAGE_RUNNERS = new Set(['bun', 'npm', 'pnpm', 'yarn', 'run'])
const PackageScripts = z.object({ scripts: z.record(z.string(), z.string()).optional() })

/** The scripts of the `package.json` in `dir`; none where there is no file; null where it cannot be read. */
function scriptsIn(dir: string): Record<string, string> | null {
  const path = join(dir, 'package.json')
  if (!existsSync(path)) return {}
  try {
    return PackageScripts.parse(JSON.parse(readFileSync(path, 'utf8'))).scripts ?? {}
  } catch {
    return null
  }
}

/**
 * Whether these shell lines (the command, and what `make -n` says it would run) start a browser test: `playwright test`,
 * as written or behind a `package.json` script, looked up where the caller stands and where a line `cd`s to. A file that
 * cannot be read counts as one, since only the mini is known to have the browser.
 */
export function runsBrowserTest(input: { lines: readonly string[]; cwd: string }): boolean {
  const dirs = new Set([input.cwd])
  const seen = new Set<string>()
  const lines = [...input.lines]
  // grows while it is read: a script's own line is judged like any other
  for (const line of lines) {
    const words = line
      .replace(/['"\\]/g, '')
      .split(LINE_WORDS)
      .filter(Boolean)
    for (const [at, word] of words.entries()) {
      const next = words.slice(at + 1).find((other) => !other.startsWith('-'))
      if (PLAYWRIGHT.test(word) && next === 'test') return true
      if ((word === 'cd' || word === '--cwd') && next !== undefined) dirs.add(resolve(input.cwd, next))
    }
    for (const [at, word] of words.entries()) {
      const runner = words[at - 1] ?? ''
      // `bun test` is bun's own runner, never a script of that name
      if (!PACKAGE_RUNNERS.has(runner) || (runner === 'bun' && word === 'test')) continue
      for (const dir of dirs) {
        const scripts = scriptsIn(dir)
        if (scripts === null) return true
        const script = Object.hasOwn(scripts, word) ? scripts[word] : undefined
        if (script === undefined || seen.has(`${dir}\0${word}`)) continue
        seen.add(`${dir}\0${word}`)
        lines.push(script)
      }
    }
  }
  return false
}
