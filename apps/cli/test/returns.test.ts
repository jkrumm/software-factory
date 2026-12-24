import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { endHost, git, home, startHost, step, worktree, write } from './box/fake-host.ts'

/** What a command changes in a warm box, back in the worktree. `mini` in a script is the worktree the lead works in. */
const read = (path: string): string => readFileSync(join(worktree, path), 'utf8')
const has = (path: string): boolean => existsSync(join(worktree, path))

beforeEach(() => {
  startHost()
  mkdirSync(join(worktree, 'dir'))
  for (const name of ['b.txt', 'dir/gone.txt']) write(name, 'old\n')
  git(worktree, 'add', '-A')
  git(worktree, 'commit', '-qm', 'two')
})
afterEach(endHost)

describe('files a command changed in a box', () => {
  test('come back, new and removed ones too, an untracked one the lead had included', async () => {
    write('untracked.txt', 'u\n')
    const { run, said } = await step(
      'echo two > a.txt; echo u2 > untracked.txt; mkdir -p new && echo n > new/made.sh && chmod +x new/made.sh; ln -s ../a.txt new/inner; rm dir/gone.txt',
    )
    expect(run).toMatchObject({ exitCode: 0, hostFailed: false })
    expect(read('a.txt')).toBe('two\n')
    expect(read('untracked.txt')).toBe('u2\n')
    expect(read('new/made.sh')).toBe('n\n')
    expect(statSync(join(worktree, 'new/made.sh')).mode & 0o100).toBe(0o100)
    expect(readlinkSync(join(worktree, 'new/inner'))).toBe('../a.txt')
    expect(has('dir')).toBe(false)
    expect(said).toContain('factory: copied back 5 changed files')
  }, 60_000)

  test('an edit made on the mini during the run is kept and named', async () => {
    const mini = `'${worktree}'`
    const { said } = await step(
      `echo box > a.txt; echo mine > ${mini}/a.txt; rm b.txt; echo mine > ${mini}/b.txt; echo box > made.txt; echo mine > ${mini}/made.txt`,
    )
    for (const path of ['a.txt', 'b.txt', 'made.txt']) {
      expect(read(path)).toBe('mine\n')
      expect(said).toContain(`factory: kept ${path} as the worktree has it`)
    }
  }, 60_000)

  test('a green run whose output names a full disk still brings its files back', async () => {
    const { run } = await step("echo 'ENOSPC: no space left on device'; echo two > a.txt")
    expect(run.exitCode).toBe(0)
    expect(read('a.txt')).toBe('two\n')
  }, 60_000)

  test('a red run removes nothing', async () => {
    const { run } = await step('rm dir/gone.txt; echo two > a.txt; exit 3')
    expect(run.exitCode).toBe(3)
    expect(read('a.txt')).toBe('two\n')
    expect(read('dir/gone.txt')).toBe('old\n')
  }, 60_000)

  test('a link out of the tree is not followed', async () => {
    mkdirSync(join(home, 'elsewhere'))
    const { said } = await step(`ln -s '${home}/elsewhere' out-link; ln -s ../.. up; mkdir d && echo x > d/f`)
    expect(has('out-link')).toBe(false)
    expect(has('up')).toBe(false)
    expect(said).toContain('kept out-link')

    // the worktree's directory became a link while the step ran: nothing is written through it
    rmSync(join(worktree, 'd'), { recursive: true })
    await step(`mkdir d && echo x > d/g; ln -s '${home}/elsewhere' '${worktree}/d'`)
    expect(existsSync(join(home, 'elsewhere/g'))).toBe(false)
  }, 60_000)

  test('an ignored file stays in the box', async () => {
    const { run } = await step('mkdir -p out && echo x > out/built')
    expect(run.exitCode).toBe(0)
    expect(has('out')).toBe(false)
  }, 60_000)

  test('a carried path git ignores stays in the box, though its index holds it', async () => {
    mkdirSync(join(worktree, 'out'))
    write('out/old.js', 'mini\n')
    const { run } = await step('echo box > out/old.js; echo n > out/new.js; rm -f out/old.js', { carry: ['out'] })
    expect(run.exitCode).toBe(0)
    expect(read('out/old.js')).toBe('mini\n')
    expect(has('out/new.js')).toBe(false)
  }, 60_000)

  test('an install says where its packages stay; without a box it goes to the mini', async () => {
    const { said } = await step(
      'mkdir -p node_modules/dep && echo x > node_modules/dep/i',
      {},
      undefined,
      undefined,
      undefined,
      true,
    )
    expect(said).toContain("the install's node_modules stay in the box on host; the mini's are left as they are")
    expect(has('node_modules')).toBe(false)

    // a run cut short leaves no mark either: the next one installs the lockfile again
    const mark = (): number | null =>
      Bun.spawnSync(['sh', '-c', `ls ${home}/factory-steps/p/box-*.run/lockfile`]).exitCode
    write('bun.lock', 'x\n')
    await step('true')
    expect(mark()).toBe(0)
    await step('sleep 30', {}, 3_000, undefined, undefined, true)
    expect(mark()).not.toBe(0)

    const none = await step('echo x', { box: false }, undefined, undefined, undefined, true)
    expect(none.run).toMatchObject({ hostFailed: true, stayHome: true })
    expect(none.run.output).toEqual([])
  }, 60_000)
})
