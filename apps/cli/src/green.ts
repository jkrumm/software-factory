import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { send } from '@software-factory/client'
import { GreenStep, type MakeCall } from '@software-factory/contract'

/**
 * What differs between two calls of one command without changing what it does: the shell's, the terminal's and the
 * session's own variables, and the factory's. Every other variable is part of the call, so an unknown one only costs a run.
 */
const VOLATILE =
  /^(_|PWD|OLDPWD|SHLVL|MAKELEVEL|TMPDIR|COLUMNS|LINES|COLORTERM|AI_AGENT|SECURITYSESSIONID|(TERM|CLAUDE|CLAUDECODE|HERDR|HC|OPENCODE|SSH|TMUX|ITERM|XPC|FACTORY)(_.*)?|LaunchInstanceID)$/

/** The command as a later call is compared by: its arguments and the variables it sees, hashed (no value leaves this host). */
export function commandKeyOf(command: readonly string[], env: Readonly<Record<string, string | undefined>>): string {
  const seen = Object.entries(env)
    .filter(([name, value]) => value !== undefined && !VOLATILE.test(name))
    .sort(([a], [b]) => (a < b ? -1 : 1))
  return new Bun.CryptoHasher('sha256').update(JSON.stringify([command, seen])).digest('hex')
}

/**
 * Whether an earlier green run already proved this call. The line that says so, having counted the answer; null: it runs
 * (no such run, a file the step returns is gone, or a server that does not say).
 */
export async function answeredByGreen(input: {
  base: string
  token: string | undefined
  name: string
  make: MakeCall | undefined
  cwd: string
  root: string
  tree: string
  commandKey: string
}): Promise<string | null> {
  const { base, token, root, name } = input
  const answer = await send({
    base,
    method: 'POST',
    path: '/slots/green',
    body: { name, make: input.make, cwd: input.cwd, tree: input.tree, commandKey: input.commandKey },
    token,
  })
  if (!answer.reached || answer.status !== 200) return null
  const green = GreenStep.safeParse(answer.json).data?.green
  if (!green || !green.returns.every((path) => existsSync(join(root, path)))) return null
  await send({ base, method: 'POST', path: '/slots/answered', body: { run: green.run }, token })
  return `factory: "${name}" already ran green on this tree (run ${green.run}, ${green.at}, on ${green.host ?? 'mini'}); not run again, \`--again\` runs it\n`
}
