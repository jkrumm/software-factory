// The test timeout of every `bun test` run from the repo root (bunfig.toml `[test] preload`), a lead's bare one
// included. Bun's own default is 5 s, and Bun 1.4 ignores `timeout` in bunfig.toml, so a run without `--timeout` failed
// on hooks that start a private Postgres cluster (failed-run slot minutes, Issue 3958).
// A preload's `setDefaultTimeout` holds for the first file of a process only, so it is put in front of each test file as
// it loads, on the file's first line to keep line numbers. A file's own `setDefaultTimeout` and a test's own timeout
// still win; `--timeout` does not, `TEST_TIMEOUT_MS` does.
import { plugin } from 'bun'
import { loadScale } from './load-scale.ts'

// The limit stretches with the host's load per core (up to 6x): at load 40 a test that takes 3 s idle takes minutes (Issue 719).
// CI has a floor of 3x: a file's limit is read as it loads, when a fresh runner's 1-minute load still reads idle, and a slow
// runner ran every scenario 3-4x longer than usual (Issue 13648).
const floor = process.env.CI ? 3 : 1
const timeoutMs = Number(process.env.TEST_TIMEOUT_MS) || Math.round(30_000 * Math.max(floor, loadScale()))

plugin({
  name: 'test-timeout',
  setup(build) {
    build.onLoad({ filter: /^(?!.*\/node_modules\/).*\.test\.tsx?$/ }, async ({ path }) => ({
      loader: path.endsWith('x') ? 'tsx' : 'ts',
      contents: `import { setDefaultTimeout as factoryTestTimeout } from 'bun:test'; factoryTestTimeout(${timeoutMs}); ${await Bun.file(path).text()}`,
    }))
  },
})
