import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { gitChanges, namesASecret } from '../../src/adapters/git/changes.ts'
import { createApp } from '../../src/api/app.ts'
import type { LeadRoutes } from '../../src/api/leads.ts'
import { leadChanges } from '../../src/app/lead-changes.ts'
import { startLead } from '../../src/app/leads-start.ts'
import { startLead as startEffect } from '../../src/domains/work/effects.ts'
import { startWorld, type World } from './world.ts'

const OWNER = 'owner-token-0123456789'
const AGENT = 'agent-token-0123456789'

let root: string
let repo: string

const git = async (...args: string[]) => {
  const run = Bun.spawn(['git', '-C', repo, ...args], { stdout: 'pipe', stderr: 'pipe' })
  const out = await new Response(run.stdout).text()
  if ((await run.exited) !== 0) throw new Error(`git ${args[0]}: ${await new Response(run.stderr).text()}`)
  return out
}
const put = (path: string, content: string | Uint8Array) => writeFile(join(repo, path), content)
const commit = async (message: string) => {
  await git('add', '-A')
  await git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', message)
}

/** A branch off the default branch with a committed, an uncommitted and an untracked change, a binary, a big and a secret file. */
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'factory-changes-'))
  repo = join(root, 'repo')
  await mkdir(repo)
  await git('init', '-q', '-b', 'master')
  await put('a.txt', 'one\ntwo\n')
  await put('b.txt', 'kept\n')
  await put('.env', 'API=old\n')
  await commit('base')
  await git('update-ref', 'refs/remotes/origin/master', 'HEAD')
  await git('switch', '-qc', 'factory/1-1')
  await put('a.txt', 'one\nthree\n')
  await put('logo.bin', new Uint8Array([0, 1, 2, 0]))
  await put('big.txt', `${'x'.repeat(99)}\n`.repeat(3_000))
  await put('.env', 'API=hidden-value\n')
  await commit('change')
  await put('b.txt', 'kept\nand more\n')
  await put('new.txt', 'never added\n')
  await mkdir(join(repo, 'keys'))
  await put('keys/site.pem', 'hidden-value\n')
})
afterAll(() => rm(root, { recursive: true, force: true }))

const indexOf = async () => {
  const path = join(repo, '.git', 'index')
  return [
    createHash('sha256')
      .update(await readFile(path))
      .digest('hex'),
    (await stat(path)).mtimeMs,
  ]
}

test('a name that says secret', () => {
  for (const path of [
    '.env',
    'apps/.env.local',
    'prod.env',
    'a/site.pem',
    'id.KEY',
    '.envrc',
    'config/secrets.yaml',
    'client_secret.prod.json',
    'credentials',
    'secrets.sh',
    'credentials.csv',
    'src/secrets.ts',
  ])
    expect(namesASecret(path), path).toBe(true)
  for (const path of ['env.ts', 'src/keys.ts', 'monkey', '.gitignore', 'secrets/README.md'])
    expect(namesASecret(path), path).toBe(false)
})

describe('the changes of a worktree', () => {
  test('committed, uncommitted and untracked; a binary and a secret by name alone; 300 KB cut and named', async () => {
    // the stat cache is stale on purpose: a plain diff would refresh the index
    await writeFile(join(repo, 'b.txt'), 'kept\nand more\n')
    const before = await indexOf()
    const read = await gitChanges().read(repo)
    if (!read.ok || read.value.kind !== 'read') throw new Error(JSON.stringify(read))
    const files = new Map(read.value.files.map((file) => [file.path, file]))
    expect(files.get('a.txt')).toMatchObject({ added: 1, removed: 1, withheld: null })
    expect(files.get('a.txt')?.text).toContain('+three')
    expect(files.get('b.txt')?.text).toContain('+and more')
    expect(files.get('logo.bin')).toMatchObject({ added: null, withheld: 'binary', text: null })
    expect(files.get('big.txt')).toMatchObject({ added: 3_000, withheld: 'cut', text: null })
    expect(files.get('.env')).toMatchObject({ withheld: 'secret', text: null })
    expect(files.get('new.txt')).toMatchObject({ untracked: true, text: null })
    expect(files.get('keys/site.pem')).toMatchObject({ untracked: true, text: null })
    expect(JSON.stringify(read.value)).not.toContain('hidden-value')
    expect(await indexOf()).toEqual(before)
  })

  test('a worktree that is gone says so', async () => {
    expect(await gitChanges().read(join(root, 'gone'))).toEqual({ ok: true, value: { kind: 'gone' } })
  })
})

describe('GET /v1/sessions/:id/changes', () => {
  let w: World
  beforeAll(async () => {
    w = await startWorld()
  })
  afterAll(async () => {
    await w.db.stop()
  })
  beforeEach(async () => {
    await w.reset()
    const issue = await w.admitted()
    await startLead(w.deps, { ...startEffect(issue, 1), issueId: issue } as never)
    await w.db.sql`UPDATE factory.lead_attempts SET worktree_path = ${repo}`
  })

  const get = (token: string, open = [{ name: 'example', repo: 'example' }]) => {
    const routes = {
      changes: (session: string) => leadChanges({ ...w.deps, changes: gitChanges() }, session),
    } as LeadRoutes
    const app = createApp({
      tokens: { owner: OWNER, agent: AGENT },
      health: { read: () => Promise.reject(new Error('unused')) },
      log: () => {},
      leads: routes,
      openProjects: async () => open,
    })
    return app.handle(
      new Request('http://localhost/v1/sessions/lead-1-1/changes', { headers: { authorization: `Bearer ${token}` } }),
    )
  }

  test('is read by the owner, not by a lead', async () => {
    const answer = await get(OWNER)
    expect(answer.status).toBe(200)
    expect(await answer.json()).toMatchObject({ session: 'lead-1-1', more: 0 })
    expect((await get(AGENT)).status).toBe(403)
  })

  test('a work repo’s lead is 404, and a tree that is gone is 404 "ended"', async () => {
    expect((await get(OWNER, [])).status).toBe(404)
    await w.db.sql`UPDATE factory.lead_attempts SET worktree_path = ${join(root, 'gone')}`
    const answer = await get(OWNER)
    expect(answer.status).toBe(404)
    expect(await answer.json()).toMatchObject({ error: 'ended' })
  })
})
