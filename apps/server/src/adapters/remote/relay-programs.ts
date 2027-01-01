/**
 * gh and rollhook for a lead on another machine, run on the mini under its own login. Their environment is made from
 * nothing: gh's `--jq` reads the environment of the process it runs in, so none of the server's reaches it.
 */
import type { RelayPrograms } from '../../domains/leads/relay.ts'
import { err, ok, portError } from '../../kernel/result.ts'
import { parseRemote } from '../github/reader.ts'
import { gitIn, runProcess, streamProcess } from '../process.ts'

/** What finding a login and a config takes. */
const KEPT = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'TMPDIR',
  'GH_CONFIG_DIR',
  'XDG_CONFIG_HOME',
  'FACTORY_DATA_DIR',
]

export function relayEnv(base: Record<string, string | undefined> = process.env): Record<string, string> {
  const env: Record<string, string> = { NO_COLOR: '1', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' }
  for (const name of KEPT) {
    const value = base[name]
    if (value !== undefined) env[name] = value
  }
  return env
}

const GIT_MS = 10_000
/** `timeout`'s own exit code */
const TIMED_OUT_EXIT = 124

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export function relayProgramsAdapter(bins: { gh: string; rollhook: string }): RelayPrograms {
  return {
    async slug(repo) {
      try {
        const done = await gitIn(repo, ['config', '--get', 'remote.origin.url'], { timeoutMs: GIT_MS })
        const remote = done.exitCode === 0 ? parseRemote(done.stdout.trim()) : undefined
        return remote
          ? ok(`${remote.owner}/${remote.name}`)
          : err(portError('refused', `${repo} has no github.com origin`))
      } catch (error) {
        return err(portError('unreadable', `the origin of ${repo} could not be read: ${reason(error)}`))
      }
    },

    async run({ program, argv, cwd, stdin, limitMs }) {
      try {
        const out = await runProcess([bins[program], ...argv], limitMs, {
          env: relayEnv(),
          cwd,
          group: true,
          stderr: 'capture',
          ...(stdin === undefined ? {} : { input: stdin }),
        })
        return out.timedOut
          ? ok({ exit: TIMED_OUT_EXIT, stdout: '', stderr: `factory relay: ${program} did not end in time\n` })
          : ok({ exit: out.exitCode, stdout: out.stdout, stderr: out.stderr })
      } catch (error) {
        return err(portError('gone', `${program} did not start: ${reason(error)}`))
      }
    },

    stream({ program, argv, cwd, stdin, limitMs }) {
      try {
        return ok(
          streamProcess([bins[program], ...argv], limitMs, {
            env: relayEnv(),
            cwd,
            ...(stdin === undefined ? {} : { input: stdin }),
          }),
        )
      } catch (error) {
        return err(portError('gone', `${program} did not start: ${reason(error)}`))
      }
    },
  }
}
