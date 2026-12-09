import { describe, expect, test } from 'bun:test'
import { bucketOf, commandLabel, cpuSeconds, diffSample, parsePs, report, type Proc } from '../host-cpu-split.ts'

const proc = (pid: number, ppid: number, args: string, secs = 0): Proc => ({ pid, ppid, secs, args })
const LEAD =
  'claude --dangerously-skip-permissions --model haiku # Operating contract\n\nYou are the lead of attempt 1 of Issue 4649'

describe('cpuSeconds', () => {
  test('reads ps cputime forms', () => {
    expect(cpuSeconds('0:01.50')).toBe(1.5)
    expect(cpuSeconds('12:34.00')).toBe(754)
    expect(cpuSeconds('1:02:03.00')).toBe(3723)
    expect(cpuSeconds('2-00:00:10')).toBe(172810)
  })
})

describe('parsePs', () => {
  test('keeps the whole args line', () => {
    expect(parsePs('  10     1  2048  0:02.00 /bin/zsh -c echo hi\n')).toEqual([
      { pid: 10, ppid: 1, rssKb: 2048, secs: 2, args: '/bin/zsh -c echo hi' },
    ])
  })
})

describe('commandLabel', () => {
  test('names the tool behind bun and node', () => {
    expect(commandLabel('bun /x/node_modules/.bin/tsc --noEmit')).toBe('tsc')
    expect(commandLabel('/Users/me/.bun/bin/bun install --frozen-lockfile')).toBe('bun install')
    expect(commandLabel('node /x/node_modules/.bin/oxlint src')).toBe('oxlint')
    expect(commandLabel('/usr/bin/git status')).toBe('git')
  })
})

describe('bucketOf', () => {
  const lead = proc(100, 1, LEAD)
  const slot = proc(200, 150, 'bun /Users/me/.local/bin/factory slot run --name x check -- make check')
  const shell = proc(150, 100, '/bin/zsh -c make')
  test('a lead session is its own bucket', () => {
    expect(bucketOf([lead])).toMatchObject({ group: 'lead session', lead: '4649' })
  })
  test('a command under a slot run is a test slot', () => {
    expect(bucketOf([proc(300, 200, 'bun test'), slot, shell, lead])).toMatchObject({
      group: 'test slot',
      lead: '4649',
    })
  })
  test('a command under the compiled executable is a test slot too', () => {
    const compiled = proc(200, 150, '/Users/me/.local/bin/factory slot run --name x check -- make check')
    expect(bucketOf([proc(300, 200, 'bun test'), compiled, shell, lead])).toMatchObject({ group: 'test slot' })
    expect(commandLabel('factory slot run --name x check -- make check')).toBe('factory cli')
  })
  test("a command outside a slot run is the lead's own", () => {
    expect(bucketOf([proc(300, 150, 'bun x/node_modules/.bin/tsc --noEmit'), shell, lead])).toMatchObject({
      group: 'outside slot',
      label: 'tsc',
      lead: '4649',
    })
  })
  test('the factory server and a daemon have no lead', () => {
    expect(bucketOf([proc(5, 1, 'bun apps/server/src/main.ts')]).group).toBe('factory server')
    expect(bucketOf([proc(6, 1, '/usr/libexec/logd')]).group).toBe('system')
  })
})

describe('diffSample', () => {
  test('counts the delta of a process seen before and the whole time of a new one', () => {
    const lead = proc(100, 1, LEAD, 10)
    const before = [lead]
    const after = [{ ...lead, secs: 12 }, proc(301, 100, 'git status', 0.5)]
    const out = diffSample(before, after, 10)
    expect(out.cores['lead session\tclaude']).toBeCloseTo(0.2)
    expect(out.cores['outside slot\tgit']).toBeCloseTo(0.05)
    expect(out.leads).toBe(1)
  })
})

describe('report', () => {
  test('prints the group table with the unattributed rest', () => {
    const text = report([
      {
        at: 'a',
        leads: 3,
        host: { cores: 4, sys: 1, user: 3, kernel: 0.5 },
        cores: { 'test slot\tbun test': 1, 'outside slot\ttsc': 0.5 },
        perLead: { '1': 1.5 },
      },
    ])
    expect(text).toContain('| test slot | 1.00 | 25 % |')
    expect(text).toContain('| short-lived or kernel | 2.00 | 50 % |')
  })
})
