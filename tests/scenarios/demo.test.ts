import { expect, setDefaultTimeout, test } from 'bun:test'
import { dirname, join } from 'node:path'

// The Console is built on a clean checkout (a minute on a loaded runner), and one Issue then runs its whole course.
setDefaultTimeout(300_000)

const DEMO = join(import.meta.dir, '..', '..', 'scripts', 'demo.ts')

/**
 * `make demo` in its once mode: filed, settled, admitted, a lead on the fake terminal, a commit, shipped, watched, closed
 * done. The PATH holds bun, git, make and the system tools only: no agw, no hc, no claude, so nothing but the fakes answers.
 */
test('DEMO_ONCE=1 runs one Issue from filed to verified with no agw, hc or claude on the PATH', async () => {
  const path = [dirname(process.execPath), '/usr/bin', '/bin', '/usr/sbin', '/opt/homebrew/bin', '/usr/local/bin'].join(
    ':',
  )
  for (const tool of ['agw', 'hc', 'claude']) {
    for (const dir of path.split(':')) expect(await Bun.file(join(dir, tool)).exists()).toBe(false)
  }
  const proc = Bun.spawn([process.execPath, DEMO], {
    env: {
      ...(process.env.PG_BIN_DIR ? { PG_BIN_DIR: process.env.PG_BIN_DIR } : {}),
      PATH: path,
      HOME: process.env.HOME ?? '/tmp',
      DEMO_ONCE: '1',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [out, err, code] = await Promise.all([proc.stdout.text(), proc.stderr.text(), proc.exited])
  expect({ code, err }).toEqual({ code: 0, err: '' })
  expect(out).toContain('the Console answers 200: http://127.0.0.1:')
  expect(out).toContain('the Issue closed done: issue_1')
})
