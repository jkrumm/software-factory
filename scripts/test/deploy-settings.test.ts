import { describe, expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DEPLOY = join(import.meta.dir, '..', 'deploy.sh')
const SHA = 'a'.repeat(40)
const now = (): number => Math.floor(Date.now() / 1000)

/**
 * Sources deploy.sh with a live release SHA, started at `started` (an epoch, or none), and a settings file written now or
 * not at all; runs `already_live` and returns its output (the log line goes to stdout too, then `rc=` of the call).
 */
async function alreadyLive(started: number | null, settings: boolean): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'deploy-settings-'))
  try {
    await writeFile(join(dir, 'deployed-sha'), `${SHA}\n`)
    if (started !== null) await writeFile(join(dir, 'started-at'), `${started}\n`)
    if (settings) await writeFile(join(dir, 'env'), 'FACTORY_SLOTS=2\n')
    const script = `
      source "${DEPLOY}"
      SHA_FILE="${dir}/deployed-sha"; STARTED_FILE="${dir}/started-at"; FACTORY_ENV_FILE="${dir}/env"
      is_healthy() { return 0; }
      already_live ${SHA}; echo "rc=$?"`
    const env: Record<string, string> = { ...(process.env as Record<string, string>) }
    delete env.FACTORY_DEPLOY_FORCE
    const proc = Bun.spawn(['bash', '-c', script], { env, stdout: 'pipe', stderr: 'pipe' })
    const [out] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
    return out.trim()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe('already_live and the settings file', () => {
  test('a settings file written before the live release started: the release is skipped, as today', async () => {
    expect(await alreadyLive(now() + 3600, true)).toBe('rc=0')
  })

  test('a settings file touched after the live release started: it restarts, and says why', async () => {
    const out = await alreadyLive(now() - 3600, true)
    expect(out).toContain('the settings file changed after aaaaaaaaaaaa started')
    expect(out.endsWith('rc=1')).toBe(true)
  })

  test('a live release with no record of its start restarts once', async () => {
    expect((await alreadyLive(null, true)).endsWith('rc=1')).toBe(true)
  })

  test('no settings file changes nothing', async () => {
    expect(await alreadyLive(now() - 3600, false)).toBe('rc=0')
  })
})
