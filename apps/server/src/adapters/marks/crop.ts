import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { CropCamera, CropRequest } from '../../domains/marks/ports.ts'
import { err, ok, portError, type PortError, type Result } from '../../kernel/result.ts'
import { EXIT_TIMEOUT, type ProcessOutcome, runProcess } from '../process.ts'

/** A mark without a viewport is cropped at this one. */
const DEFAULT_VIEWPORT = { width: 1600, height: 1100 }
/** `shared-chrome ensure` itself waits up to 90 s for a Chrome to start. */
const ENSURE_MS = 100_000
const NAVIGATE_MS = 60_000
const STEP_MS = 30_000
/** A crashed server's browser context is closed by the CLI after this long. */
const IDLE_MS = 120_000
/** A page that keeps the network busy is cropped as it stands after this long. */
const SETTLE_MS = 10_000

export interface BrowserCropOptions {
  dataDir: string
  run?: typeof runProcess
}

/** What the CLI said went wrong: the line after its `### Error` heading, else its first. */
function reasonOf(done: ProcessOutcome): string {
  if (done.exitCode === EXIT_TIMEOUT) return 'timed out'
  const lines = `${done.stdout}\n${done.stderr}`
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const heading = lines.indexOf('### Error')
  return (lines[heading + 1] ?? `exit ${done.exitCode}`).slice(0, 200)
}

/** The clip of the element's box in a full-page screenshot, a fixed element's viewport box moved by the scroll. */
function clipCode(request: CropRequest, path: string): string {
  const box = JSON.stringify(request.box)
  const scroll = request.fixed ? 'await page.evaluate(() => [scrollX, scrollY])' : '[0, 0]'
  return `async page => { const box = ${box}; const [x, y] = ${scroll}; await page.screenshot({ path: ${JSON.stringify(path)}, type: 'png', fullPage: true, scale: 'css', clip: { x: box.x + x, y: box.y + y, width: box.width, height: box.height } }) }`
}

/**
 * A mark's crop on this machine's shared headless Chrome (dotfiles `rules/browser.md`), in a browser context of its own:
 * a fresh load of the page at the mark's viewport, the element by its selector, else the box it had. CSS pixels.
 */
export function browserCrop({ dataDir, run = runProcess }: BrowserCropOptions): CropCamera {
  const work = join(dataDir, 'marks', '.work')

  return {
    async crop(request): Promise<Result<void, PortError>> {
      // the url comes from a page: only a web page is loaded, never a local file
      if (!/^https?:$/.test(URL.parse(request.url)?.protocol ?? '')) {
        return err(portError('refused', 'not an http page'))
      }
      const partial = `${request.out}.partial`
      const session = `marks-${request.mark}`
      let scratch: string | null = null
      try {
        await mkdir(work, { recursive: true })
        await mkdir(dirname(request.out), { recursive: true })
        const cwd = (scratch = await mkdtemp(join(work, `${session}-`)))
        const call = (cmd: string[], timeoutMs: number) => run(cmd, timeoutMs, { cwd, stderr: 'capture' })
        const failed = (step: string, done: ProcessOutcome) =>
          err(portError('unreadable', `${step}: ${reasonOf(done)}`))
        const browser = (args: string[], timeoutMs = STEP_MS) =>
          call(['playwright-cli', `-s=${session}`, ...args], timeoutMs)

        const chrome = await call(['shared-chrome', 'ensure'], ENSURE_MS)
        if (chrome.exitCode !== 0) return failed('shared-chrome ensure', chrome)
        try {
          const { width, height } = request.viewport ?? DEFAULT_VIEWPORT
          const opening: [string, string[], number][] = [
            ['attach', ['attach', `--cdp=${chrome.stdout.trim()}`, `--idle-timeout=${IDLE_MS}`], STEP_MS],
            ['open', ['tab-new', `--isolated-context=${session}`, request.url], NAVIGATE_MS],
            ['resize', ['resize', String(width), String(height)], STEP_MS],
            [
              'settle',
              [
                'run-code',
                `async page => { await page.waitForLoadState('networkidle', { timeout: ${SETTLE_MS} }).catch(() => {}) }`,
              ],
              STEP_MS,
            ],
          ]
          for (const [step, args, timeoutMs] of opening) {
            const done = await browser(args, timeoutMs)
            if (done.exitCode !== 0) return failed(step, done)
          }
          // a path from the page that starts with a dash would be read as an option, never as a selector
          const element = request.selector.startsWith('-')
            ? null
            : await browser(['screenshot', request.selector, `--filename=${partial}`, '--type=png'])
          if (element?.exitCode !== 0) {
            if (!request.box)
              return element ? failed('screenshot', element) : err(portError('refused', 'no selector and no box'))
            const clipped = await browser(['run-code', clipCode(request, partial)])
            if (clipped.exitCode !== 0) return failed('clip', clipped)
          }
          await rename(partial, request.out)
          return ok(undefined)
        } finally {
          await browser(['detach'])
        }
      } catch (error) {
        return err(portError('unreadable', (error instanceof Error ? error.message : String(error)).slice(0, 200)))
      } finally {
        await rm(partial, { force: true }).catch(() => undefined)
        if (scratch) await rm(scratch, { recursive: true, force: true }).catch(() => undefined)
      }
    },
  }
}
