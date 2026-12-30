import { until } from 'basalt-server/test'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { controlPathOf, type SshHostLink, sshHostLink } from '../../src/adapters/remote/link.ts'
import { fixedClock } from '../../src/kernel/clock.ts'

let dir: string
let control: string
let links: SshHostLink[]
const clock = fixedClock('2026-12-30T12:00:00Z')

beforeEach(async () => {
  // under /tmp: a unix socket path is short there on every host
  dir = await mkdtemp('/tmp/factory-link-test-')
  control = join(dir, 'control')
  await copyFile(join(import.meta.dir, 'fake-ssh.sh'), join(dir, 'ssh'))
  links = []
})
afterEach(async () => {
  await Promise.all(links.map((link) => link.close()))
  await rm(dir, { recursive: true, force: true })
})

function linkOf(
  backoff: (ms: number, closed: Promise<void>) => Promise<void> = async () => {},
  cut?: () => boolean,
): SshHostLink {
  const made = sshHostLink({
    target: 'lead-host',
    controlPath: control,
    clock,
    ssh: join(dir, 'ssh'),
    backoff,
    checkEveryMs: 50,
    ...(cut ? { cut } : {}),
  })
  if (!made.ok) throw new Error(made.error.detail)
  links.push(made.value)
  return made.value
}

const calls = async (): Promise<string[]> =>
  (await readFile(join(dir, 'argv.log'), 'utf8').catch(() => '')).split('\n').filter((line) => line !== '')
const forwarded = async (socket: string) =>
  (await calls()).filter((line) => line.includes(`-O forward -R ${socket}:`)).length
const removed = async (socket: string) =>
  (await calls()).filter((line) => line.endsWith(`-- 'rm' '-f' '${socket}'`)).length

const killMaster = async () => process.kill(Number(await readFile(control, 'utf8')), 'SIGKILL')

test('a killed master is replaced and every wanted forward added again, its stale socket removed first', async () => {
  const link = linkOf()
  link.start()
  await until(() => link.state().up, 'the link', 10_000)
  const first = link.state().since
  expect((await link.addForward('a', '/remote/a.sock', join(dir, 'a'))).ok).toBe(true)
  expect((await link.addForward('b', '/remote/b.sock', join(dir, 'b'))).ok).toBe(true)
  const before = [await removed('/remote/a.sock'), await removed('/remote/b.sock')]

  clock.advance(5_000)
  await killMaster()
  await until(
    async () => (await forwarded('/remote/a.sock')) === 2 && (await forwarded('/remote/b.sock')) === 2,
    'the link',
    10_000,
  )

  expect(link.state().up).toBe(true)
  expect(link.state().since.getTime()).toBeGreaterThan(first.getTime())
  expect([await removed('/remote/a.sock'), await removed('/remote/b.sock')]).toEqual(before.map((n) => n + 1))
  const all = await calls()
  const last = (part: string) => all.findLastIndex((line) => line.includes(part))
  expect(last(`'rm' '-f' '/remote/a.sock'`)).toBeLessThan(last('-O forward -R /remote/a.sock:'))
})

test('a cut link goes down and stays down, and comes back with its forwards once the cut is gone', async () => {
  let cut = false
  const link = linkOf(undefined, () => cut)
  link.start()
  await until(() => link.state().up, 'the link', 10_000)
  await link.addForward('a', '/remote/a.sock', join(dir, 'a'))

  cut = true
  await until(() => !link.state().up, 'the cut', 10_000)
  const ran = await link.run(['true'], 1_000)
  expect(ran.ok ? null : ran.error.kind).toBe('gone')
  const masters = async () => (await calls()).filter((line) => line.startsWith('-M ')).length
  const before = await masters()
  await Bun.sleep(1_200)
  expect(await masters()).toBe(before)

  cut = false
  await until(async () => (await forwarded('/remote/a.sock')) === 2, 'the link again', 10_000)
  expect(link.state().up).toBe(true)
})

test('a dropped forward is cancelled and not added again', async () => {
  const link = linkOf()
  link.start()
  await until(() => link.state().up, 'the link', 10_000)
  await link.addForward('a', '/remote/a.sock', join(dir, 'a'))
  await link.addForward('b', '/remote/b.sock', join(dir, 'b'))
  expect((await link.dropForward('a')).ok).toBe(true)
  expect((await calls()).some((line) => line.includes('-O cancel -R /remote/a.sock:'))).toBe(true)

  await killMaster()
  await until(async () => (await forwarded('/remote/b.sock')) === 2, 'the link', 10_000)
  expect(await forwarded('/remote/a.sock')).toBe(1)
})

test('a forward asked for while the link is down answers an error and opens at the connect', async () => {
  const link = linkOf()
  const asked = await link.addForward('a', '/remote/a.sock', join(dir, 'a'))
  expect(asked.ok ? null : asked.error.kind).toBe('gone')
  const ran = await link.run(['true'], 1_000)
  expect(ran.ok ? null : ran.error.kind).toBe('gone')
  link.start()
  await until(async () => (await forwarded('/remote/a.sock')) === 1, 'the link', 10_000)
})

test('a failing connect is tried again after 1 s, doubling to 60 s', async () => {
  await Bun.write(join(dir, 'fail'), '')
  const delays: number[] = []
  const link = linkOf((ms, closed) => {
    delays.push(ms)
    return delays.length < 8 ? Promise.resolve() : closed
  })
  link.start()
  await until(() => delays.length === 8, 'the link', 10_000)
  expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000])
  expect(link.state().up).toBe(false)
})

test('a command answers its exit code, and one that hangs ends at its timeout', async () => {
  const link = linkOf()
  link.start()
  await until(() => link.state().up, 'the link', 10_000)
  const ran = await link.run(['printf', '%s', "it's; $HOME"], 5_000)
  expect(ran.ok && ran.value).toEqual({ exit: 0, stdout: "it's; $HOME", stderr: '' })
  const hung = await link.run(['sleep', '30'], 200)
  expect(hung.ok ? null : hung.error.kind).toBe('timeout')
})

test('a directory is copied to the host and back', async () => {
  const link = linkOf()
  link.start()
  await until(() => link.state().up, 'the link', 10_000)
  await mkdir(join(dir, 'from', 'sub'), { recursive: true })
  await Bun.write(join(dir, 'from', 'sub', 'a file'), 'words')
  expect((await link.copy(join(dir, 'from'), join(dir, 'there'), 'to_host', 10_000)).ok).toBe(true)
  expect((await link.copy(join(dir, 'there'), join(dir, 'back'), 'from_host', 10_000)).ok).toBe(true)
  expect(await Bun.file(join(dir, 'back', 'sub', 'a file')).text()).toBe('words')
  const gone = await link.copy(join(dir, 'nothing'), join(dir, 'none'), 'from_host', 10_000)
  expect(gone.ok).toBe(false)
})

test('a master an earlier server left is closed before the first connect', async () => {
  const stale = Bun.spawn([join(dir, 'ssh'), '-M', '-N', '-S', control, 'lead-host'])
  await until(() => Bun.file(control).exists(), 'the link', 10_000)
  const link = linkOf()
  link.start()
  await stale.exited
  await until(() => link.state().up, 'the link', 10_000)
  expect(Number(await readFile(control, 'utf8'))).not.toBe(stale.pid)
})

test('close ends the master', async () => {
  const link = linkOf()
  link.start()
  await until(() => link.state().up, 'the link', 10_000)
  const pid = Number(await readFile(control, 'utf8'))
  await link.close()
  expect(link.state().up).toBe(false)
  expect(() => process.kill(pid, 0)).toThrow()
})

test('a socket path over 100 bytes is refused with its length', async () => {
  const long = `/tmp/${'x'.repeat(100)}`
  const made = sshHostLink({ target: 'lead-host', controlPath: long, clock })
  expect(made.ok ? '' : made.error.detail).toContain('the control socket path is 105 bytes')
  const added = await linkOf().addForward('a', '/remote/a.sock', long)
  expect(added.ok ? '' : added.error.detail).toContain('the local socket path is 105 bytes')
})

test('the control path is short, its own and the same for the same server and host', () => {
  const path = controlPathOf('/data', 'vps', 'lead-host')
  expect(path).toBe(controlPathOf('/data', 'vps', 'lead-host'))
  expect(path).not.toBe(controlPathOf('/other', 'vps', 'lead-host'))
  expect(path.length).toBeLessThan(40)
})
