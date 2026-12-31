// scans: config/lead-parity.json deploy/leads apps/server/src/domains/leads/relay.ts scripts/lead-kit.ts
import { describe, expect, test } from 'bun:test'
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RELAY_PROGRAMS } from '@software-factory/contract'
import { type CheckRoomDeps, checkRoom } from '../../src/app/check-room.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import { type LeadHost, type Placing, placementRefusal } from '../../src/domains/capacity/placement.ts'
import { firstFailure, judge, ParityList, parityScript, uncovered } from '../../src/domains/leads/parity.ts'
import { MINI_ONLY_PROGRAMS, RELAYED_PROGRAMS } from '../../src/domains/leads/relay.ts'

const ROOT = join(import.meta.dir, '../../../..')
const list = ParityList.parse(JSON.parse(readFileSync(join(ROOT, 'config/lead-parity.json'), 'utf8')))

describe('the probe list', () => {
  test('a relay entry, a shim and an image package with no probe are named', () => {
    const shims = readdirSync(join(ROOT, 'deploy/leads/shims'))
    const apt = /apt-get install -y --no-install-recommends ([^&\\]+)/.exec(
      readFileSync(join(ROOT, 'deploy/leads/Dockerfile'), 'utf8'),
    )?.[1]
    const packages = (apt ?? '').trim().split(/\s+/)
    expect(packages.length).toBeGreaterThan(8)
    expect([
      ...uncovered(list, 'shim', shims),
      ...uncovered(list, 'relay', [...RELAY_PROGRAMS, ...RELAYED_PROGRAMS]),
      ...uncovered(list, 'shim', MINI_ONLY_PROGRAMS),
      ...uncovered(list, 'pkg', [...packages, 'actionlint', 'lefthook', 'uv', 'npm']),
    ]).toEqual([])
    expect(uncovered(list, 'relay', ['gh', 'kubectl'])).toEqual(['relay:kubectl'])
  })

  test('names are unique', () => {
    expect(new Set(list.probes.map((p) => p.name)).size).toBe(list.probes.length)
  })
})

/** The probes of the list this test runs for real, in a fake lead home. */
const only = (...names: string[]): ParityList => ({
  // the bundle's covered entries are those of the whole list, so every other probe stays as a passing stand-in
  probes: list.probes.map((p) =>
    names.includes(p.name) ? p : { ...p, run: 'true', expect: undefined, seen: undefined },
  ),
})

async function inHome(
  probes: ParityList,
  options: { linked?: boolean; extra?: string; path?: string; addresses?: string[]; ports?: number } = {},
) {
  const home = mkdtempSync(join(tmpdir(), 'parity-'))
  try {
    const bundle = join(home, '.claude')
    const account = join(home, 'account')
    for (const dir of [join(bundle, 'skills/commit'), join(bundle, 'agents'), account])
      mkdirSync(dir, { recursive: true })
    for (const file of ['CLAUDE.md', 'settings.json', 'skills/commit/SKILL.md']) writeFileSync(join(bundle, file), 'x')
    for (const dir of ['hooks', 'rules', 'output-styles', 'link-account'])
      mkdirSync(join(bundle, dir), { recursive: true })
    chmodSync(join(bundle, 'link-account'), 0o755)
    for (const item of ['CLAUDE.md', 'settings.json', 'hooks', 'skills', 'agents', 'rules', 'output-styles']) {
      if (item !== 'CLAUDE.md' || options.linked !== false) symlinkSync(join(bundle, item), join(account, item))
    }
    if (options.extra) writeFileSync(join(bundle, options.extra), 'x')
    const script = parityScript(probes, { refs: [], addresses: options.addresses ?? [] })
    const child = Bun.spawn(['bash', '-c', script], {
      env: { HOME: home, CLAUDE_CONFIG_DIR: account, PATH: options.path ?? '/usr/bin:/bin' },
      stdout: 'pipe',
    })
    return judge(probes, await new Response(child.stdout).text(), new Set())
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

describe('a run', () => {
  test('a missing tool is red and named', async () => {
    expect((await inHome(only('tool git'))).filter((r) => !r.ok)).toEqual([])
    // a PATH with the script's own helpers and no git
    const bin = mkdtempSync(join(tmpdir(), 'parity-bin-'))
    for (const tool of ['bash', 'base64', 'tail', 'tr', 'rm']) symlinkSync(Bun.which(tool) as string, join(bin, tool))
    const gone = await inHome(only('tool git'), { path: bin })
    rmSync(bin, { recursive: true, force: true })
    expect(firstFailure(gone)).toStartWith('tool git: ')
  })

  test('an unlinked rule file is red and named, a linked one is not', async () => {
    const probes = only('global files linked', 'bundle covered', 'skills')
    expect((await inHome(probes)).filter((r) => !r.ok)).toEqual([])
    expect(firstFailure(await inHome(probes, { linked: false }))).toBe('global files linked: CLAUDE.md is not linked')
  })

  test('a bundle entry nothing probes is red', async () => {
    expect(firstFailure(await inHome(only('bundle covered'), { extra: 'commands' }))).toBe(
      'bundle covered: commands has no probe',
    )
  })

  test('a private address that answers is red and named', async () => {
    const server = createServer((socket) => socket.end())
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    try {
      const probes = only('private addresses are closed')
      const script = parityScript(probes, { refs: [], addresses: ['127.0.0.1'] }).replace(
        /export PARITY_PORTS='[^']*'/,
        `export PARITY_PORTS='${port}'`,
      )
      const child = Bun.spawn(['bash', '-c', script], {
        env: { PATH: '/usr/bin:/bin:/opt/homebrew/bin' },
        stdout: 'pipe',
      })
      const result = judge(probes, await new Response(child.stdout).text(), new Set()).find(
        (r) => r.name === 'private addresses are closed',
      )
      expect(result?.ok).toBe(false)
      expect(result?.said).toContain(`127.0.0.1:${port} answers`)
    } finally {
      server.close()
    }
  })

  test('no address to try is red, and a hook line the mini never got is red', async () => {
    expect(firstFailure(await inHome(only('private addresses are closed')))).toStartWith(
      'private addresses are closed: ',
    )
    const hook: ParityList = { probes: [{ name: 'hook', run: 'true', seen: 'hook' }] }
    const output = 'probe\thook\t0\t'
    expect(judge(hook, output, new Set())[0]?.ok).toBe(false)
    expect(judge(hook, output, new Set(['hook']))[0]?.ok).toBe(true)
    expect(judge(hook, '', new Set(['hook']))[0]).toEqual({ name: 'hook', ok: false, said: 'did not run' })
  })
})

describe('what is stored of a run', () => {
  const KIT = 'a'.repeat(40)
  const stored: { kit: string; image: string; ok: boolean; failed: string | null }[] = []
  const none = async () => ok(undefined)
  const host = (signedIn: boolean) => () => ({
    state: () => ({ up: true, since: new Date() }),
    run: async () =>
      ok({
        exit: 0,
        stdout: `kit ${KIT}\nimage factory-lead:x\n${signedIn ? 'account yes\n' : ''}192.0.2.1\n`,
        stderr: '',
      }),
    addForward: none,
    dropForward: none,
  })
  const deps = (over: Partial<CheckRoomDeps>): CheckRoomDeps =>
    ({
      hosts: () => ({ name: 'vps', accounts: ['one'], docker: null }),
      links: host(true) as never,
      checkouts: { discard: none, open: none },
      containers: { prepare: async () => err(portError('gone', 'account one not signed in')), remove: none },
      refs: async () => ok([]),
      repo: async () => ok('/repo'),
      list: async () => ok(list),
      record: async (check: (typeof stored)[number]) => {
        stored.push(check)
        return ok(undefined)
      },
      clock: { now: () => new Date() },
      ...over,
    }) as unknown as CheckRoomDeps

  test('a host with a gap is red under the kit it has; a mini-side failure is stored nowhere', async () => {
    const answer = await checkRoom(deps({ links: host(false) as never }))('vps')
    expect(answer.ok && answer.value.ok).toBe(false)
    expect(stored).toMatchObject([
      { kit: KIT, image: 'factory-lead:x', failed: 'container: account one not signed in' },
    ])
    const down = async () => err(portError('timeout', 'git did not answer'))
    for (const over of [
      { checkouts: { discard: none, open: down } },
      { containers: { prepare: down, remove: none } },
    ]) {
      expect((await checkRoom(deps(over as never))('vps')).ok).toBe(false)
    }
    expect(stored).toHaveLength(1)
  })

  test('a host read that fails once is asked again, one that keeps failing says why', async () => {
    const waits: number[] = []
    const sleep = async (ms: number) => {
      waits.push(ms)
    }
    const failing = (times: number) => {
      const up = host(false)()
      let asked = 0
      const link = {
        ...up,
        run: async () => (++asked > times ? up.run() : ok({ exit: 1, stdout: '', stderr: 'no such container\n' })),
      }
      return (() => link) as never
    }
    expect((await checkRoom(deps({ links: failing(1), sleep }))('vps')).ok).toBe(true)
    expect(waits).toHaveLength(1)
    expect(await checkRoom(deps({ links: failing(3), sleep }))('vps')).toMatchObject({
      ok: false,
      error: { detail: 'vps could not be read: no such container' },
    })
    expect(waits).toHaveLength(3)
  })
})

describe('placement', () => {
  const NOW = new Date('2026-12-30T12:00:00Z')
  const host: LeadHost = {
    name: 'vps',
    leads: { atMost: 2, projects: ['p'], accounts: ['one'], silenceMinutes: 20, seats: null },
    linkUp: true,
    check: { ok: true, failed: null },
    reading: {
      at: NOW,
      cores: 12,
      load1: 1,
      ramMib: 24_000,
      availableMib: 16_000,
      diskSizeBytes: 500 * 1024 ** 3,
      diskUsedBytes: 100 * 1024 ** 3,
      memoryPressure: 0,
      ioPressure: 0,
    },
    pressure: { memory: 1, io: 1, from: 'default' },
  }
  const candidate: Placing = {
    project: { name: 'p', source: 'file', project: {} },
    role: 'lead',
    lane: null,
    staysOnMini: false,
  }
  const refusal = (check: LeadHost['check']) =>
    placementRefusal({ ...host, check }, candidate, { leads: 1, unsampled: 0 }, NOW)

  test('a red or unchecked host takes no new lead; one that is green does', () => {
    expect(refusal({ ok: true, failed: null })).toBeNull()
    expect(refusal({ ok: false, failed: 'tool git: exit 1' })).toBe("vps's check is red: tool git: exit 1")
    expect(refusal(null)).toContain('not checked')
  })
})
