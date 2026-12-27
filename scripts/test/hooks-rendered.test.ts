// scans: scripts/hooks-rendered.sh integrations/claude-code/hooks.json
import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dir, '../..')
const source = JSON.parse(readFileSync(join(root, 'integrations/claude-code/hooks.json'), 'utf8')) as {
  hooks: Record<string, unknown[]>
}

/** The check against this checkout's hooks.json, with one enabled and one disabled account under a temporary HOME. */
function run(settings: string | null) {
  const home = mkdtempSync(join(tmpdir(), 'hooks-rendered-'))
  try {
    mkdirSync(join(home, '.claude-test'))
    if (settings !== null) writeFileSync(join(home, '.claude-test/settings.json'), settings)
    const registry = join(home, 'registry.json')
    writeFileSync(
      registry,
      JSON.stringify({
        accounts: {
          test: { enabled: true, dir: '~/.claude-test' },
          off: { enabled: false, dir: '~/.claude-off' },
        },
      }),
    )
    const done = Bun.spawnSync(['/bin/bash', join(root, 'scripts/hooks-rendered.sh'), root, registry], {
      env: { ...process.env, HOME: home },
    })
    return { code: done.exitCode, err: done.stderr.toString() }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

test('settings that hold every entry, beside others, pass', () => {
  const hooks = { ...source.hooks, Stop: [{ hooks: [] }, ...(source.hooks.Stop ?? [])] }
  expect(run(JSON.stringify({ hooks })).code).toBe(0)
})

test('a removed entry is named with its account and the render command', () => {
  const { Interrupt: _removed, ...hooks } = source.hooks
  const { code, err } = run(JSON.stringify({ hooks }))
  expect(code).toBe(1)
  expect(err).toContain('account test lacks the hooks.json entry Interrupt: ')
  expect(err).toContain('factory hook interrupt')
  expect(err).toContain('_render-settings SETTINGS_DIR=')
  expect(err).not.toContain('account off')
})

test('a settings file that cannot be read fails', () => {
  for (const settings of [null, '', '{ nope']) {
    const { code, err } = run(settings)
    expect(code).toBe(1)
    expect(err).toContain('account test: cannot read')
  }
})
