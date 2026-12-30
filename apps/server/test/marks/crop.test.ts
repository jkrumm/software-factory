import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { browserCrop } from '../../src/adapters/marks/crop.ts'
import { EXIT_TIMEOUT, type ProcessOutcome, type runProcess } from '../../src/adapters/process.ts'
import type { CropRequest } from '../../src/domains/marks/ports.ts'

let dir: string
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'mark-crop-'))
})
afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

const request = (name: string, over: Partial<CropRequest> = {}): CropRequest => ({
  mark: 'mark_7',
  url: 'http://127.0.0.1:5173/?tab=log',
  selector: '.card > h2',
  box: { x: 10, y: 20, width: 30, height: 40 },
  fixed: false,
  viewport: { width: 1800, height: 1200 },
  out: join(dir, 'marks', 'repo', name),
  ...over,
})

/** A CLI that writes the screenshot it is asked for; `fails` names the calls that exit 1. */
function fake(fails: (cmd: string) => boolean = () => false) {
  const calls: string[] = []
  const run: typeof runProcess = async (cmd) => {
    const line = cmd.join(' ')
    calls.push(line.replace(/^playwright-cli -s=\S+ /, ''))
    const done = (exitCode: number, stdout: string): ProcessOutcome => ({
      exitCode,
      stdout,
      stderr: '',
      timedOut: false,
    })
    if (fails(line)) return done(1, '### Error\n".card > h2" does not match any elements.\n')
    const path = /--filename=(\S+)/.exec(line)?.[1] ?? /path: "([^"]+)"/.exec(line)?.[1]
    if (path) await writeFile(path, 'png')
    return done(0, cmd[0] === 'shared-chrome' ? 'http://127.0.0.1:9223\n' : '')
  }
  return { calls, run }
}

const steps = (calls: string[]) => calls.map((call) => call.split(' ')[0])

describe('the crop adapter on a fake CLI', () => {
  test('runs the steps in order in a session of the mark and renames the file into place', async () => {
    const cli = fake()
    const asked = request('mark_7-before.png')
    const done = await browserCrop({ dataDir: dir, run: cli.run }).crop(asked)
    expect(done.ok).toBe(true)
    expect(steps(cli.calls)).toEqual([
      'shared-chrome',
      'attach',
      'tab-new',
      'resize',
      'run-code',
      'screenshot',
      'detach',
    ])
    expect(cli.calls[2]).toBe('tab-new --isolated-context=marks-mark_7 http://127.0.0.1:5173/?tab=log')
    expect(cli.calls[3]).toBe('resize 1800 1200')
    expect(cli.calls[5]).toBe(`screenshot .card > h2 --filename=${asked.out}.partial --type=png`)
    expect(await Bun.file(asked.out).exists()).toBe(true)
    expect(await Bun.file(`${asked.out}.partial`).exists()).toBe(false)
    expect(await readdir(join(dir, 'marks', '.work'))).toEqual([])
  })

  test('a mark without a viewport is cropped at 1600 by 1100', async () => {
    const cli = fake()
    await browserCrop({ dataDir: dir, run: cli.run }).crop(request('default.png', { viewport: null }))
    expect(cli.calls).toContain('resize 1600 1100')
  })

  test('a selector that fails falls back to the box, a fixed element moved by the scroll', async () => {
    for (const fixed of [false, true]) {
      const cli = fake((line) => line.includes(' screenshot '))
      const done = await browserCrop({ dataDir: dir, run: cli.run }).crop(request(`box-${fixed}.png`, { fixed }))
      expect(done.ok).toBe(true)
      const clip = cli.calls.at(-2) ?? ''
      expect(clip).toContain('fullPage: true')
      expect(clip).toContain('"x":10,"y":20,"width":30,"height":40')
      expect(clip.includes('[scrollX, scrollY]')).toBe(fixed)
      expect(cli.calls.at(-1)).toBe('detach')
    }
  })

  test('a failed crop says why, detaches and leaves no file', async () => {
    const cli = fake((line) => line.includes(' screenshot ') || line.includes('clip:'))
    const asked = request('gone.png')
    const done = await browserCrop({ dataDir: dir, run: cli.run }).crop(asked)
    expect(done).toEqual({
      ok: false,
      error: { kind: 'unreadable', detail: 'clip: ".card > h2" does not match any elements.' },
    })
    expect(cli.calls.at(-1)).toBe('detach')
    expect(await Bun.file(asked.out).exists()).toBe(false)
  })

  test('with no box, the failed screenshot is the failure; a killed step says it timed out', async () => {
    const cli = fake((line) => line.includes(' screenshot '))
    const done = await browserCrop({ dataDir: dir, run: cli.run }).crop(request('nobox.png', { box: null }))
    expect(done.ok ? '' : done.error.detail).toStartWith('screenshot: ')
    const hung = await browserCrop({
      dataDir: dir,
      run: async () => ({ exitCode: EXIT_TIMEOUT, stdout: '', stderr: '', timedOut: true }),
    }).crop(request('hung.png'))
    expect(hung.ok ? '' : hung.error.detail).toBe('shared-chrome ensure: timed out')
  })

  test('a path that would be read as an option goes to the box', async () => {
    const cli = fake()
    const done = await browserCrop({ dataDir: dir, run: cli.run }).crop(
      request('dash.png', { selector: '--filename=x' }),
    )
    expect(done.ok).toBe(true)
    expect(steps(cli.calls)).not.toContain('screenshot')
  })

  test('only a web page is loaded', async () => {
    const cli = fake()
    const done = await browserCrop({ dataDir: dir, run: cli.run }).crop(
      request('file.png', { url: 'file:///etc/hosts' }),
    )
    expect(done.ok).toBe(false)
    expect(cli.calls).toEqual([])
  })
})
