import { afterAll, beforeEach, describe, expect, test } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { RelayAnswer } from '@software-factory/contract'
import { relayAgwAdapter } from '../../src/adapters/agw/relay.ts'
import { leadRoutes, type LeadRoutes } from '../../src/api/leads.ts'
import { asRemoteLead } from '../../src/api/remote-lead.ts'
import { type RelayDeps, relayProgram } from '../../src/app/relay.ts'
import type { LeadAttempt } from '../../src/domains/leads/ports.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'
import type { ConsoleShot } from '../../src/domains/leads/relay.ts'

const base = realpathSync(mkdtempSync('/tmp/factory-relay-'))
const jobs = join(base, 'jobs')
const repo = join(base, 'repo')
const twin = join(base, 'repo', 'twin')
const log = join(base, 'agw.log')
const bin = join(base, 'agw')
mkdirSync(twin, { recursive: true })
// records its arguments and its directory; prepare makes a job dir, status names it, submit echoes stdin
writeFileSync(
  bin,
  `#!/bin/sh
echo "$(pwd) $*" >> '${log}'
job='${jobs}/rv_abc'
case "$2" in
  prepare)
    mkdir -p "$job/tree"
    echo "job=$job worktree=$job/tree repo=${repo}" > "$job/prompt.txt"
    echo "{\\"status\\":\\"ready\\",\\"jobId\\":\\"rv_abc\\",\\"jobDir\\":\\"$job\\",\\"worktree\\":\\"$job/tree\\",\\"head\\":\\"1234567\\"}" ;;
  status) echo "{\\"job\\":{\\"jobDir\\":\\"$job\\"}}" ;;
  submit) cat ;;
  *) echo '{}' ;;
esac
`,
)
chmodSync(bin, 0o755)
afterAll(() => rmSync(base, { recursive: true, force: true }))

const calls = (): string[] => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [])
let twins = 0
beforeEach(() => {
  rmSync(log, { force: true })
  rmSync(jobs, { recursive: true, force: true })
  twins = 0
})

const row = (issue: IssueId) =>
  ({
    issue,
    attempt: 1,
    host: 'vps',
    repoPath: repo,
    branch: 'factory/7-1',
    account: 'acc-1',
  }) as unknown as LeadAttempt

const shots: ConsoleShot[] = []
const deps: RelayDeps = {
  uow: {
    run: (work) =>
      work({ leads: { attempt: async (issue: IssueId) => row(issue), relayMissed: async () => {} } as never }),
    inTransaction: () => false,
  },
  checkouts: {
    twinThere: async () => ok(twin),
    twin: async () => {
      twins++
      return ok({ path: twin, head: '1234567' })
    },
  },
  agw: relayAgwAdapter({ bin }),
  programs: {} as never,
  console: {
    repo: 'repo',
    camera: {
      take: async (shot) => {
        shots.push(shot)
        return shot.path === '/broken'
          ? err(portError('unreadable', 'picture: timed out'))
          : ok({ png: 'cG5n', text: 'words of the page' })
      },
    },
  },
}

const routes = leadRoutes({ relay: (lead, body) => relayProgram(deps, lead, body) } as LeadRoutes)

/** The relay as the socket of Issue `issue`'s lead gets it. */
async function relay(argv: string[], options: { issue?: number; stdin?: string; program?: string } = {}) {
  const request = new Request('http://localhost/v1/relay', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      program: options.program ?? 'agw',
      argv,
      ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
    }),
  })
  const lead = { issue: `issue_${options.issue ?? 7}` as IssueId, attempt: 1, repo: 'proj' }
  const response = await routes.handle(asRemoteLead(request, lead))
  expect(response.status).toBe(200)
  return RelayAnswer.parse(await response.json())
}

const PREPARE = ['review', 'prepare', '--scope', 'main..HEAD', '--commit']

describe('relay', () => {
  test.each([
    ['an argument starting with @', ['research', 'q', '--context-runs', '@/etc/hosts']],
    ['a flag value starting with @', ['review', 'prepare', '--scope=main..HEAD', '--context=@notes.md']],
    ['--input', ['review', 'status', '--input', 'x.json']],
    ['--pr', [...PREPARE, '--pr', '12']],
    ['scope uncommitted', ['review', 'prepare', '--scope', 'uncommitted']],
    ['no scope, which is uncommitted', ['review', 'prepare', '--commit']],
    ['the group vault', ['vault', 'search', 'x']],
  ])('refuses %s and never runs agw', async (_, argv) => {
    const answer = await relay(argv)
    expect(answer.exit).not.toBe(0)
    expect(answer.stderr.trim().split('\n')).toHaveLength(1)
    expect(calls()).toEqual([])
  })

  test('prepare runs in the twin with the attempt account and returns the job without its tree', async () => {
    const answer = await relay([...PREPARE, '--cwd', '/factory/work', '--account', 'other'])
    expect(answer.exit).toBe(0)
    expect(twins).toBe(1)
    expect(calls()).toEqual([
      `${twin} review prepare --scope=main..HEAD --commit --cwd=${twin} --account=acc-1 --format=json`,
    ])
    expect(answer.job?.checkouts).toEqual([twin, repo])
    expect(answer.job?.files.map((file) => file.path)).toEqual(['prompt.txt'])
  })

  test("another Issue's lead cannot submit, dispose or cancel the job", async () => {
    await relay(PREPARE)
    for (const argv of [
      ['review', 'submit', 'rv_abc', '--commit'],
      ['review', 'dispose', 'rv_abc', 'f1', 'fixed', '--commit'],
      ['review', 'cancel', 'rv_abc', '--commit'],
    ]) {
      rmSync(log, { force: true })
      const answer = await relay(argv, { issue: 8, stdin: 'reply' })
      expect(answer.exit).not.toBe(0)
      // only the read of whose job it is
      expect(calls()).toEqual([`${repo} review status rv_abc --format=json`])
    }
    const own = await relay(['review', 'submit', 'rv_abc', '--commit'], { stdin: 'the reply' })
    expect(own).toMatchObject({ exit: 0, stdout: 'the reply' })
  })

  test('web and research run as given, in the twin', async () => {
    await relay(['web', 'search', 'bun unix socket'])
    expect(calls()).toEqual([`${twin} web search bun unix socket`])
  })

  test('only prepare and covered fetch the pushed branch', async () => {
    await relay(PREPARE)
    await relay(['review', 'covered', '--range', 'main..HEAD'])
    expect(twins).toBe(2)
    await relay(['review', 'cancel', 'rv_abc', '--commit'])
    await relay(['web', 'search', 'x'])
    expect(twins).toBe(2)
    expect(calls().at(-2)).toStartWith(`${twin} review cancel rv_abc`)
  })

  test("web and research take no --cwd or --account of the lead's", async () => {
    for (const flag of ['--account=other', '--cwd']) {
      expect((await relay(['web', 'search', 'x', flag])).exit).not.toBe(0)
    }
    expect(calls()).toEqual([])
  })

  test('a help flag takes nothing else of the call to agw', async () => {
    await relay(['review', 'submit', 'rv_abc', '--commit', '--reply', '-h', '--pr', '12'], { issue: 8 })
    expect(calls()).toEqual([`${repo} review submit --help`])
  })

  test('a request that is not from a lead socket is refused', async () => {
    const response = await routes.handle(
      new Request('http://localhost/v1/relay', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ program: 'agw', argv: PREPARE }),
      }),
    )
    expect(response.status).toBe(403)
    expect(calls()).toEqual([])
  })
})

describe('console-shot', () => {
  const shot = (argv: string[]) => relay(argv, { program: 'console-shot' })
  beforeEach(() => {
    shots.length = 0
  })

  test('takes the named page and answers its words and the picture as a file', async () => {
    const answer = await shot(['/limits?x=1', '--width=390', '--theme', 'light', '--tap', 'Machines', '--tap=Mini'])
    expect(shots).toEqual([
      { path: '/limits?x=1', width: 390, height: 1200, theme: 'light', taps: ['Machines', 'Mini'] },
    ])
    expect(answer).toMatchObject({
      exit: 0,
      stdout: 'words of the page\n',
      files: [{ name: 'limits-x-1-390x1200-light-tap2.png', base64: 'cG5n' }],
    })
  })

  test.each([
    ['a whole address', ['https://example.com']],
    ['another host by two slashes', ['//example.com']],
    ['another host by a backslash', ['/\\example.com']],
    ['two paths', ['/', '/limits']],
    ['no path', []],
    ['a width out of range', ['/', '--width', '9000']],
    ['an unknown flag', ['/', '--headed']],
    ['a tap read as a file', ['/', '--tap', '@notes']],
  ])('refuses %s and takes nothing', async (_, argv) => {
    expect((await shot(argv)).exit).not.toBe(0)
    expect(shots).toEqual([])
  })

  test('a picture that failed is an error with no file, never an empty one', async () => {
    const answer = await shot(['/broken'])
    expect(answer).toMatchObject({ exit: 1, stderr: 'console-shot: picture: timed out\n' })
    expect(answer.files).toBeUndefined()
  })

  test('another repo than the Console takes none', async () => {
    const other = { ...deps, console: { ...deps.console, repo: 'elsewhere' } }
    const answer = await relayProgram(
      other,
      { issue: 'issue_7' as IssueId, attempt: 1 },
      {
        program: 'console-shot',
        argv: ['/'],
      },
    )
    expect(answer).toMatchObject({ ok: true, value: { exit: 2 } })
    expect(shots).toEqual([])
  })

  test('--help is answered with nothing taken', async () => {
    const answer = await shot(['--help'])
    expect(answer).toMatchObject({ exit: 0 })
    expect(answer.stdout).toStartWith('console-shot <path>')
    expect(shots).toEqual([])
  })
})
