import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { send } from '@software-factory/client'
import { GreenStep, type MakeCall, whenWords } from '@software-factory/contract'
import type { Endpoint } from './endpoint.ts'

/**
 * What differs between two calls of one command without changing what it does: the shell's, the terminal's and the
 * session's own variables, and the factory's. Every other variable is part of the call, so an unknown one only costs a run.
 */
const VOLATILE =
  /^(_|PWD|OLDPWD|SHLVL|MAKELEVEL|TMPDIR|COLUMNS|LINES|COLORTERM|AI_AGENT|SECURITYSESSIONID|(TERM|CLAUDE|CLAUDECODE|HERDR|HC|OPENCODE|SSH|TMUX|ITERM|XPC|FACTORY)(_.*)?|LaunchInstanceID|FNM_MULTISHELL_PATH|STARSHIP_SESSION_KEY|OSC7577_TOKEN)$/

/** An fnm shell's directory on PATH: a link to the Node version it uses, the same in every shell that uses that version. */
const FNM_SHELL = /\/fnm_multishells\//
/** An account's rm-guard directory on PATH: each account has its own config directory, so one entry per account. */
const RM_GUARD = /(^|\/)\.claude[^/]*\/rm-guard(\/|$)/

function resolvedOr(entry: string): string {
  try {
    return realpathSync(entry)
  } catch {
    return entry
  }
}

/**
 * PATH as a call is compared by: an fnm shell's entry is the Node version it links to, an account's rm-guard entry is
 * none, and every other entry keeps its place and its count.
 */
function pathKeyOf(path: string): string {
  return path
    .split(':')
    .filter((entry) => !RM_GUARD.test(entry))
    .map((entry) => (FNM_SHELL.test(entry) ? resolvedOr(entry) : entry))
    .join(':')
}

/** The command as a later call is compared by: its arguments and the variables it sees, hashed (no value leaves this host). */
export function commandKeyOf(command: readonly string[], env: Readonly<Record<string, string | undefined>>): string {
  const seen = Object.entries(env)
    .flatMap(([name, value]): [string, string][] =>
      value === undefined || VOLATILE.test(name) ? [] : [[name, name === 'PATH' ? pathKeyOf(value) : value]],
    )
    .sort(([a], [b]) => (a < b ? -1 : 1))
  return new Bun.CryptoHasher('sha256').update(JSON.stringify([command, seen])).digest('hex')
}

/** The answer of an earlier run: the lines for stderr and the exit code. */
export interface Answered {
  lines: string
  exitCode: number
}

/**
 * Whether an earlier run already answers this call, having counted the answer; null: it runs (no such run, a file a green
 * step returns is gone, or a server that does not say).
 */
export async function answeredByRun(input: {
  endpoint: Endpoint
  token: string | undefined
  name: string
  make: MakeCall | undefined
  cwd: string
  root: string
  tree: string
  commandKey: string
}): Promise<Answered | null> {
  const { endpoint, token, root, name } = input
  const answer = await send({
    ...endpoint,
    method: 'POST',
    path: '/slots/green',
    body: { name, make: input.make, cwd: input.cwd, tree: input.tree, commandKey: input.commandKey },
    token,
  })
  if (!answer.reached || answer.status !== 200) return null
  const found = GreenStep.safeParse(answer.json).data
  const green = found?.green
  const red = found?.red
  const run = green?.run ?? red?.run
  if (run === undefined || (green && !green.returns.every((path) => existsSync(join(root, path))))) return null
  await send({ ...endpoint, method: 'POST', path: '/slots/answered', body: { run }, token })
  const ran = (colour: string, at: string, host: string | null): string =>
    `factory: "${name}" already ran ${colour} on this tree (run ${run}, ${whenWords(at)}, on ${host ?? 'mini'}); not run again`
  if (green) return { lines: `${ran('green', green.at, green.host)}, \`--again\` runs it\n`, exitCode: 0 }
  if (!red) return null
  const failed = red.failed.map((test) => `  ${test.file ?? test.suite}: ${test.name}\n`).join('')
  const rest = red.failures > red.failed.length ? `  and ${red.failures - red.failed.length} more\n` : ''
  return {
    lines: `${ran('red', red.at, red.host)} (exit ${red.exitCode}). Failed tests:\n${failed}${rest}factory: change the code, or run it again with \`--again\` or FACTORY_SLOT_AGAIN=1 (a flaky test, something outside the tree such as a missing install)\n`,
    exitCode: red.exitCode,
  }
}
