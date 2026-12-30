import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { browserCrop } from '../../src/adapters/marks/crop.ts'
import { EXIT_TIMEOUT, type ProcessOutcome, runProcess } from '../../src/adapters/process.ts'
import { CROP_TRIES } from '../../src/domains/marks/mark.ts'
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

/** What the CLI steps of the live test get together: five loads of 6 to 15 s each at load 28 on the mini. */
const LIVE_BUDGET_MS = 420_000

/**
 * The real CLIs on a clock of the test's own: a step gets the adapter's timeout or what is left of the budget, so a
 * hung or slow step ends as a failed crop and not as the test's timeout. `detach` keeps its whole timeout.
 */
function clocked(budgetMs: number) {
  const end = Date.now() + budgetMs
  const seconds = new Map<string, number>()
  const killed: string[] = []
  const run: typeof runProcess = async (cmd, timeoutMs, options) => {
    const step = cmd[0] === 'playwright-cli' ? (cmd[2] ?? '') : cmd.join(' ')
    const limit = step === 'detach' ? timeoutMs : Math.max(1, Math.min(timeoutMs, end - Date.now()))
    const started = Date.now()
    const done = await runProcess(cmd, limit, options)
    seconds.set(step, (seconds.get(step) ?? 0) + (Date.now() - started) / 1000)
    if (done.timedOut) killed.push(`${step} after ${Math.round(limit / 1000)} s`)
    return done
  }
  const report = () =>
    `killed: ${killed.join(', ') || 'none'}; seconds by step: ${[...seconds].map(([step, s]) => `${step} ${Math.round(s)}`).join(', ')}`
  return { run, report, spent: () => Date.now() >= end }
}

/**
 * The measurement on the real CLIs, on a host that has them (the mini; CI has none): a page scrolled 800 pixels down,
 * where the clip of the toolbar's document box must show what the element's own screenshot shows.
 * The fixture is flat colours: Chrome dithers a gradient either of two ways from one load to the next (one step in 255),
 * and the shots are compared byte for byte.
 */
describe.skipIf(!Bun.which('shared-chrome') || !Bun.which('playwright-cli'))('the crop adapter on this Chrome', () => {
  const page = `<!doctype html><body style="margin:0"><div style="height:1200px"></div>
<div id="hit" style="width:200px;height:80px;box-sizing:border-box;border-left:100px solid #00c;background:#c00">element</div>
<div style="height:2000px"></div><div id="pin" style="position:fixed;left:40px;top:30px;width:90px;height:40px;background:#0a0">fixed</div>
<script>window.scrollTo(0, 800)</script></body>`

  test(
    'the box fallback shows the element its selector shows, also for a fixed one',
    async () => {
      const server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: () => new Response(page, { headers: { 'content-type': 'text/html' } }),
      })
      try {
        const clock = clocked(LIVE_BUDGET_MS)
        const camera = browserCrop({ dataDir: dir, run: clock.run })
        // one load of the page, tried as often as the pass tries a crop: on a loaded host one CLI step can fail once
        const shot = (name: string, over: Partial<CropRequest>) => async () => {
          const asked = request(name, { url: server.url.href, viewport: { width: 800, height: 600 }, ...over })
          let done = await camera.crop(asked)
          for (let attempt = 1; !done.ok && attempt < CROP_TRIES && !clock.spent(); attempt += 1) {
            done = await camera.crop(asked)
          }
          if (!done.ok) throw new Error(`${name}: ${done.error.detail} (${clock.report()})`)
          return Buffer.from(await Bun.file(asked.out).arrayBuffer()).toString('base64')
        }
        // two shots that differ are both loaded again: a page still painting on a loaded host differs from its next
        // load, and the comparison is about the pixels, not about the timing
        const same = async (one: () => Promise<string>, other: () => Promise<string>) => {
          let pair = [await one(), await other()]
          for (let attempt = 1; pair[0] !== pair[1] && attempt < CROP_TRIES; attempt += 1) {
            pair = [await one(), await other()]
          }
          expect(pair[1]).toBe(pair[0] ?? '')
          return pair[0] ?? ''
        }
        const element = { x: 0, y: 1200, width: 200, height: 80 }
        const selected = await same(
          shot('live-selector.png', { selector: '#hit', box: null }),
          shot('live-box.png', { selector: '#none', box: element }),
        )
        // the control: the same box 800 pixels off shows something else
        const off = shot('live-off.png', { selector: '#none', box: { ...element, y: 400 } })
        expect(await off()).not.toBe(selected)
        const viewportBox = { x: 40, y: 30, width: 90, height: 40 }
        await same(
          shot('live-pin.png', { selector: '#pin', box: null }),
          shot('live-pin-box.png', { selector: '#none', box: viewportBox, fixed: true }),
        )
      } finally {
        await server.stop(true)
      }
      // above the budget: the last crop's `detach` still runs, and the failure is the crop's, with its step
    },
    LIVE_BUDGET_MS + 60_000,
  )
})
