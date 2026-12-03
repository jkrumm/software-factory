import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileRoles } from '../../src/adapters/leads/roles.ts'

let dir: string
let file: string

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'roles-'))
  file = join(dir, 'roles.json')
  writeFileSync(
    file,
    JSON.stringify({
      roles: {
        lead: { tier: 'sonnet', effort: 'high' },
        stub: { tier: 'open', effort: 'high', program: 'stub' },
        lost: { tier: 'open', effort: 'high', program: 'gone' },
        bare: { tier: 'open', effort: 'high' },
      },
    }),
  )
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

test('a row names its program; a row without one names none', async () => {
  const roles = fileRoles(file, ['claude-code', 'stub'])
  expect(await roles.role('stub')).toEqual({ ok: true, value: { tier: 'open', effort: 'high', program: 'stub' } })
  expect(await roles.lead()).toEqual({ ok: true, value: { tier: 'sonnet', effort: 'high' } })
})

test('a row naming a program no profile has is refused, naming the row; the other rows still read', async () => {
  const roles = fileRoles(file, ['claude-code', 'stub'])
  const lost = await roles.role('lost')
  expect(lost.ok ? null : lost.error.kind).toBe('refused')
  expect(lost.ok ? '' : lost.error.detail).toContain('role "lost" names program "gone"')
  expect((await roles.role('lead')).ok).toBe(true)
})

test('the tracked table has the three open rows: their tier, the opencode program, and role get prints no program', async () => {
  const { entryOf, parseRoleTable } = await import('@software-factory/contract')
  const table = parseRoleTable(await Bun.file(new URL('../../../../config/roles.json', import.meta.url)).text(), [
    'claude-code',
    'opencode',
  ])
  for (const role of ['open-light', 'open-lead', 'open-strong'] as const) {
    const open = table.get(role)
    expect(open).toEqual({ role, tier: role, effort: 'high', program: 'opencode' })
    expect(JSON.stringify(entryOf(open as NonNullable<typeof open>))).toBe(
      `{"role":"${role}","tier":"${role}","effort":"high"}`,
    )
  }
  expect(table.has('open')).toBe(false)
})

test('a row of tier open with no program is refused: open is no Claude Code word', async () => {
  const bare = await fileRoles(file, ['claude-code', 'stub']).role('bare')
  expect(bare.ok ? null : bare.error.kind).toBe('refused')
  expect(bare.ok ? '' : bare.error.detail).toContain('role "bare" has the tier open')
})
