/**
 * A picture of the live Console for a lead on another machine, which cannot reach it: this machine's shared headless Chrome
 * loads the Console listener on loopback in a context of its own. It only reads: every request but a GET or HEAD of the
 * Console (or of an image) is aborted there, so a tap starts nothing, and the listener gives a local write no token anyway.
 */
import { join } from 'node:path'
import type { ConsoleCamera, ConsoleShot } from '../../domains/leads/relay.ts'
import { ok } from '../../kernel/result.ts'
import { runProcess } from '../process.ts'
import { inSharedChrome, stepFailed } from '../shared-chrome.ts'

/** The load, up to eight taps and the picture. */
const SHOT_MS = 150_000
const IDLE_MS = 180_000
/** A page that keeps the network busy is taken as it stands after this long. */
const SETTLE_MS = 6_000
const MAX_TEXT = 20_000

export interface ConsoleCameraOptions {
  dataDir: string
  /** the Console listener's port on loopback */
  port: number
  run?: typeof runProcess
}

/** Runs inside the browser's driver, so it names nothing of this file. */
function shotCode(shot: ConsoleShot, origin: string, out: string): string {
  const input = JSON.stringify({ ...shot, origin, out, settle: SETTLE_MS, most: MAX_TEXT })
  return `async page => {
  const o = ${input};
  const context = await page.context().browser().newContext({ viewport: { width: o.width, height: o.height }, colorScheme: o.theme, serviceWorkers: 'block' });
  try {
    await context.route('**/*', (route) => {
      const request = route.request();
      const reads = request.method() === 'GET' || request.method() === 'HEAD';
      const own = request.url().startsWith(o.origin + '/') || request.resourceType() === 'image';
      return reads && own ? route.continue() : route.abort();
    });
    const tab = await context.newPage();
    const settle = async () => {
      await tab.waitForLoadState('networkidle', { timeout: o.settle }).catch(() => {});
      await tab.waitForTimeout(500);
    };
    await tab.goto(o.origin + o.path, { timeout: 30000 });
    await settle();
    for (const name of o.taps) {
      const named = ['button', 'link', 'tab', 'menuitem', 'radio', 'option'].reduce(
        (found, role) => found.or(tab.getByRole(role, { name, exact: true })),
        tab.getByText(name, { exact: true }),
      );
      try {
        await named.filter({ visible: true }).first().click({ timeout: 10000 });
      } catch {
        throw new Error('nothing named "' + name + '" to tap in view; on a narrow width the navigation is behind its button');
      }
      await settle();
    }
    await tab.screenshot({ path: o.out, type: 'png', scale: 'css' });
    const main = tab.locator('main');
    const words = await ((await main.count()) ? main.first() : tab.locator('body')).innerText();
    return words.slice(0, o.most);
  } finally {
    await context.close();
  }
}`
}

/** What `--raw run-code` answers a script that returned: its string, as JSON. Anything else is the CLI's error. */
function returned(stdout: string): string | null {
  try {
    const value: unknown = JSON.parse(stdout)
    return typeof value === 'string' ? value : null
  } catch {
    return null
  }
}

export function consoleCamera({ dataDir, port, run = runProcess }: ConsoleCameraOptions): ConsoleCamera {
  const work = join(dataDir, 'console-shots')
  const origin = `http://127.0.0.1:${port}`
  let taken = 0

  return {
    take(shot) {
      const session = `console-shot-${process.pid}-${++taken}`
      return inSharedChrome({ run, work, session, idleMs: IDLE_MS }, async ({ browser, scratch }) => {
        const out = join(scratch, 'shot.png')
        const opened = await browser(['tab-new', `--isolated-context=${session}`, 'about:blank'])
        if (opened.exitCode !== 0) return stepFailed('open', opened)
        const done = await browser(['--raw', 'run-code', shotCode(shot, origin, out)], SHOT_MS)
        // the CLI answers 0 for a script that threw; only a returned string is the page's words
        const words = done.exitCode === 0 ? returned(done.stdout) : null
        if (words === null) return stepFailed('picture', done)
        const png = Buffer.from(await Bun.file(out).arrayBuffer()).toString('base64')
        return ok({ png, text: words })
      })
    },
  }
}
