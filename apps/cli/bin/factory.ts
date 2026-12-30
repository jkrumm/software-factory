#!/usr/bin/env bun
// A module marker: top-level await needs one, and the file has no import or export.
// oxlint-disable-next-line unicorn/require-module-specifiers
export {}

// `factory hook` runs inside every hook of a session, so it gets the lean path: nothing but the hook module is loaded.
if (process.argv[2] === 'hook' && process.argv[3] === 'save') {
  const { saveHookMain } = await import('../src/hook-save.ts')
  process.exitCode = await saveHookMain(process.env)
} else if (process.argv[2] === 'hook') {
  const { hookMain } = await import('../src/hook.ts')
  process.exitCode = await hookMain(process.argv.slice(3), process.env)
} else {
  const { run } = await import('../src/run.ts')
  const { callerCwd } = await import('../src/caller-cwd.ts')
  process.exitCode = await run(process.argv.slice(2), {
    env: process.env,
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
    stdin: () => Bun.stdin.text(),
    readFile: (path) => Bun.file(path).text(),
    readBase64: async (path) => Buffer.from(await Bun.file(path).arrayBuffer()).toString('base64'),
    cwd: callerCwd,
  })
}
