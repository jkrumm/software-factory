import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { adoptSession, loginOf, restamp } from '../../src/adapters/hc/session-owner.ts'

const iu = { accountUuid: 'uuid-iu', organizationUuid: 'org-iu' }
const me2 = { accountUuid: 'uuid-me2', organizationUuid: 'org-me2' }
const stamp = (who: typeof iu) =>
  JSON.stringify({
    type: 'session-owner',
    accountUuid: who.accountUuid,
    organizationUuid: who.organizationUuid,
    via: 'login',
    sessionId: 's1',
  })
const other = JSON.stringify({ type: 'assistant', text: 'a "session-owner" mention' })

describe('restamp', () => {
  test('names the new login on every owner record of another login', () => {
    const out = restamp([stamp(iu), other, stamp(iu)].join('\n'), me2).split('\n')
    expect(JSON.parse(out[0] ?? '')).toMatchObject({
      type: 'session-owner',
      accountUuid: 'uuid-me2',
      organizationUuid: 'org-me2',
      via: 'login',
    })
    expect(out[1]).toBe(other)
    expect(JSON.parse(out[2] ?? '')).toMatchObject({ accountUuid: 'uuid-me2' })
  })

  test('drops the old organization when the new login has none', () => {
    const out = restamp(stamp(iu), { accountUuid: 'uuid-x', organizationUuid: undefined })
    expect(JSON.parse(out)).not.toHaveProperty('organizationUuid')
  })

  test('leaves a transcript that already names the login, or has no owner record, as it is', () => {
    const text = [stamp(me2), other, ''].join('\n')
    expect(restamp(text, me2)).toBe(text)
    expect(restamp(other, me2)).toBe(other)
  })
})

describe('adoptSession', () => {
  let root: string
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'session-owner-'))
  })
  afterAll(() => rm(root, { recursive: true, force: true }))

  test('rewrites the transcript found under any account directory, once, and a second call changes nothing', async () => {
    const shared = join(root, 'shared')
    await mkdir(join(shared, 'proj'), { recursive: true })
    await writeFile(join(shared, 'proj', 's1.jsonl'), [stamp(iu), other].join('\n'))
    await mkdir(join(root, 'me2'), { recursive: true })
    await symlink(shared, join(root, 'me2', 'projects'))
    const dirs = [shared, join(root, 'me2', 'projects'), join(root, 'missing')]

    expect(await adoptSession({ session: 's1', projectsDirs: dirs, owner: me2 })).toBe(true)
    expect(await readFile(join(shared, 'proj', 's1.jsonl'), 'utf8')).toContain('uuid-me2')
    expect(await adoptSession({ session: 's1', projectsDirs: dirs, owner: me2 })).toBe(false)
  })

  test('a session with no transcript is left alone', async () => {
    expect(await adoptSession({ session: 'nope', projectsDirs: [root], owner: me2 })).toBe(false)
  })
})

describe('loginOf', () => {
  test('reads the login of a config directory; null when there is none', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'login-of-'))
    await writeFile(
      join(dir, '.claude.json'),
      JSON.stringify({ oauthAccount: { accountUuid: 'u', organizationUuid: 'o', emailAddress: 'x' } }),
    )
    expect(await loginOf(join(dir, '.claude.json'))).toEqual({ accountUuid: 'u', organizationUuid: 'o' })
    expect(await loginOf(join(dir, 'absent.json'))).toBeNull()
    await rm(dir, { recursive: true, force: true })
  })
})
