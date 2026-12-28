import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { basaltUiSkill } from '../../src/adapters/basalt/ui.ts'

// The skill a lead is told is the one the basalt hook names: a site-only install names basalt-site, any other basalt-design.

let dir = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'basalt-ui-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/** A worktree with the hook, and the install record as given (a string is written as it is). */
function installed(record: object | string | null) {
  mkdirSync(join(dir, '.basalt'), { recursive: true })
  writeFileSync(join(dir, '.basalt', 'hook.mjs'), '// hook\n')
  if (record !== null) {
    writeFileSync(join(dir, '.basalt', 'manifest.json'), typeof record === 'string' ? record : JSON.stringify(record))
  }
}

describe('the basalt-ui skill a lead is told', () => {
  test('no hook in the worktree names no skill', async () => {
    expect(await basaltUiSkill().skill(dir)).toBeNull()
  })

  test('an install record with no hook names no skill', async () => {
    mkdirSync(join(dir, '.basalt'), { recursive: true })
    writeFileSync(join(dir, '.basalt', 'manifest.json'), JSON.stringify({ roots: { web: 'app' } }))
    expect(await basaltUiSkill().skill(dir)).toBeNull()
  })

  test('an app root names basalt-design', async () => {
    installed({ profile: 'app', roots: { 'apps/console/src': 'app' } })
    expect(await basaltUiSkill().skill(dir)).toBe('basalt-design')
  })

  test('a site-only install, or site with tokens, names basalt-site', async () => {
    installed({ roots: { web: 'site' } })
    expect(await basaltUiSkill().skill(dir)).toBe('basalt-site')
    installed({ roots: { web: 'site', 'packages/tokens': 'tokens' } })
    expect(await basaltUiSkill().skill(dir)).toBe('basalt-site')
  })

  test('a site root beside an app root names basalt-design', async () => {
    installed({ roots: { web: 'site', 'apps/console/src': 'app' } })
    expect(await basaltUiSkill().skill(dir)).toBe('basalt-design')
  })

  test('a record with no roots reads its profile, and no profile names basalt-design as the hook does', async () => {
    installed({ profile: 'site' })
    expect(await basaltUiSkill().skill(dir)).toBe('basalt-site')
    installed({})
    expect(await basaltUiSkill().skill(dir)).toBe('basalt-design')
  })

  test('an install record that does not read says nothing', async () => {
    installed('{ not json')
    expect(await basaltUiSkill().skill(dir)).toBeNull()
  })
})
