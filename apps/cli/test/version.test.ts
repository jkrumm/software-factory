import { describe, expect, test } from 'bun:test'
import { run } from '../src/run.ts'

const SHA = '0123456789abcdef0123456789abcdef01234567'

async function version(args: string[], execPath?: string) {
  let out = ''
  const code = await run(['version', ...args], {
    env: {},
    out: (text) => {
      out += text
    },
    err: () => {},
    stdin: () => Promise.resolve(''),
    readFile: (path) => Bun.file(path).text(),
    execPath: () => execPath,
  })
  return { code, out }
}

describe('factory version', () => {
  test('a deployed release names its commit, in JSON and plain', async () => {
    const path = `/home/x/.software-factory/releases/${SHA}/bin/factory`
    expect(await version([], path)).toEqual({ code: 0, out: `{"version":"0.0.0","release":"${SHA}"}\n` })
    expect(await version(['--format', 'plain'], path)).toEqual({ code: 0, out: `0.0.0 ${SHA}\n` })
  })

  test('anywhere else the answer is the version alone', async () => {
    expect(await version([], '/usr/local/bin/bun')).toEqual({ code: 0, out: '{"version":"0.0.0"}\n' })
    const notSha = `/x/releases/${SHA.slice(1)}/bin/factory`
    expect(await version(['--format', 'plain'], notSha)).toEqual({ code: 0, out: '0.0.0\n' })
  })
})
