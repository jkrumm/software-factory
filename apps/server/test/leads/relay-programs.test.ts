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
import { RelayAnswer, RelayEvent } from '@software-factory/contract'
import { leadRequestFiles } from '../../src/adapters/leads/request-files.ts'
import { relayEnv, relayProgramsAdapter } from '../../src/adapters/remote/relay-programs.ts'
import { leadRoutes, type LeadRoutes } from '../../src/api/leads.ts'
import { asRemoteLead } from '../../src/api/remote-lead.ts'
import { leadRequests } from '../../src/app/lead-requests.ts'
import { relayProgram, type RelayDeps } from '../../src/app/relay.ts'
import { planRelay } from '../../src/domains/leads/relay.ts'
import type { LeadAttempt } from '../../src/domains/leads/ports.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'

const base = realpathSync(mkdtempSync('/tmp/factory-relay-programs-'))
const repo = join(base, 'repo')
const twin = join(repo, 'twin')
const log = join(base, 'ran.log')
mkdirSync(twin, { recursive: true })
Bun.spawnSync(['git', 'init', '-q', repo])
Bun.spawnSync(['git', '-C', repo, 'remote', 'add', 'origin', 'https://github.com/owner/proj.git'])

/** Records its directory and arguments; `run watch 7` writes twice and fails, `pr view` answers the pull request. */
const gh = join(base, 'gh')
writeFileSync(
  gh,
  `#!/bin/sh
echo "$(pwd) $*" >> '${log}'
case "$1 $2 $3" in
  "run watch 7") echo started; sleep 0.2; echo failed >&2; exit 8 ;;
  "pr view factory/7-1") echo '{"number":4,"headRefName":"factory/7-1","isCrossRepository":false}' ;;
  "pr view 9") echo '{"number":9,"headRefName":"factory/8-1","isCrossRepository":false}' ;;
  "pr view 10") echo '{"number":10,"headRefName":"factory/7-1","isCrossRepository":true}' ;;
  *) echo ok ;;
esac
`,
)
chmodSync(gh, 0o755)
afterAll(() => rmSync(base, { recursive: true, force: true }))

const calls = (): string[] => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [])
let missed: string[] = []
beforeEach(() => {
  rmSync(log, { force: true })
  missed = []
})

const deps: RelayDeps = {
  uow: {
    run: (work) =>
      work({
        leads: {
          attempt: async () =>
            ({ attempt: 1, host: 'vps', repoPath: repo, branch: 'factory/7-1' }) as unknown as LeadAttempt,
          relayMissed: async (issue: IssueId, attempt: number, program: string) => {
            missed.push(`${issue}-${attempt} ${program}`)
          },
        } as never,
      }),
    inTransaction: () => false,
  },
  checkouts: { twinThere: async () => ok(twin), twin: async () => ok({ path: twin, head: '1234567' }) },
  agw: { run: async () => ok({ exit: 0, stdout: '', stderr: '' }) } as never,
  programs: relayProgramsAdapter({ gh, rollhook: gh }),
  console: { repo: 'none', camera: {} as never },
}

const routes = leadRoutes({ relay: (lead, body) => relayProgram(deps, lead, body) } as LeadRoutes)

async function relay(program: string, argv: string[]) {
  const request = new Request('http://localhost/v1/relay', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ program, argv }),
  })
  const response = await routes.handle(asRemoteLead(request, { issue: 'issue_7' as IssueId, attempt: 1, repo: 'proj' }))
  expect(response.status).toBe(200)
  if (!response.headers.get('content-type')?.startsWith('application/x-ndjson'))
    return { streamed: false, ...RelayAnswer.parse(await response.json()) }
  const events = (await response.text())
    .trim()
    .split('\n')
    .map((line) => RelayEvent.parse(JSON.parse(line)))
  const text = (key: 'out' | 'err') =>
    events.map((event) => (key in event ? Buffer.from((event as never)[key], 'base64').toString() : '')).join('')
  const last = events.at(-1)
  return { streamed: true, exit: last && 'exit' in last ? last.exit : null, stdout: text('out'), stderr: text('err') }
}

describe('relayed programs', () => {
  test('gh run watch streams in the twin, with the repo the server adds, and returns its exit code', async () => {
    const answer = await relay('gh', ['run', 'watch', '7'])
    expect(answer).toEqual({ streamed: true, exit: 8, stdout: 'started\n', stderr: 'failed\n' })
    expect(calls()).toEqual([`${twin} run watch 7 --interval=60 --repo=owner/proj`])
  })

  test.each([
    ['gh', ['api', '-X', 'POST', 'repos/{owner}/{repo}/issues']],
    ['gh', ['api', '-XPOST', 'repos/{owner}/{repo}/issues']],
    ['gh', ['api', '--method=DELETE', 'repos/{owner}/{repo}']],
    ['gh', ['api', '-f', 'a=b', 'repos/{owner}/{repo}/issues']],
    ['gh', ['api', 'repos/other/repo/issues']],
    ['gh', ['api', 'repos/owner/proj-other']],
    ['gh', ['api', 'repos/owner/proj/../other']],
    ['gh', ['api', 'user']],
    ['gh', ['api', 'graphql']],
    ['gh', ['pr', 'merge', '4']],
    ['gh', ['auth', 'token']],
    ['gh', ['run', 'list', '-R', 'other/repo']],
    ['gh', ['run', 'list', '--repo=other/repo']],
    ['gh', ['pr', 'view', 'https://github.com/other/repo/pull/1']],
    ['gh', ['pr', 'view', '--web']],
    ['gh', ['pr', 'edit', '--body-file', 'notes.md']],
    ['gh', ['workflow', 'run', 'ci.yml', '-F', 'a=b']],
    ['gh', ['api', 'repos/{owner}/{repo}/issues', '-q', '@/etc/hosts']],
    ['gh', ['run', 'view', '@x']],
    ['agw', ['prose-gate', 'draft.md']],
    ['agw', ['hdx', 'write', 'x']],
    ['rollhook', ['deploy', 'app']],
    ['rollhook', ['rollback', 'app']],
    ['make', ['deploy']],
    ['secrets-run', ['read', 'op://vault/item']],
    ['nmap', ['host']],
  ])('refuses %s %j with one line, runs nothing and counts it', async (program, argv) => {
    const answer = await relay(program, argv)
    expect(answer.exit).not.toBe(0)
    expect(answer.stderr.trim().split('\n')).toHaveLength(1)
    expect(answer.stderr).toContain('factory lead to-mini issue_7 --attempt 1 --reason')
    expect(calls()).toEqual([])
    expect(missed).toEqual([`issue_7-1 ${program}`])
  })

  test('docker ps exits non-zero, names to-mini and adds one to the count', async () => {
    const answer = await relay('docker', ['ps'])
    expect(answer.exit).toBe(2)
    expect(answer.stderr).toContain('factory lead to-mini')
    expect(missed).toEqual(['issue_7-1 docker'])
  })

  test.each([['9'], ['10']])("gh pr edit %s, another's pull request, is refused after one look", async (pull) => {
    const answer = await relay('gh', ['pr', 'edit', pull, '--title', 'x'])
    expect(answer.exit).toBe(2)
    expect(calls().some((call) => call.includes('pr edit'))).toBe(false)
    expect(missed).toEqual(['issue_7-1 gh'])
  })

  test("gh pr edit of the attempt's own pull request runs, by its number", async () => {
    const answer = await relay('gh', ['pr', 'edit', '--title', 'x'])
    expect(answer.exit).toBe(0)
    expect(calls().at(-1)).toBe(`${twin} pr edit 4 --title=x --repo=owner/proj`)
  })

  test('gh api reads under the own repo, its placeholders filled by the server', async () => {
    await relay('gh', ['api', '/repos/{owner}/{repo}/actions/runs?per_page=1', '--jq', '.total_count'])
    expect(calls()).toEqual([`${twin} api repos/owner/proj/actions/runs?per_page=1 --jq=.total_count`])
  })

  test('a program gets no secret of the server', () => {
    const env = relayEnv({ PATH: '/bin', HOME: '/h', FACTORY_TOKEN: 'x', DATABASE_URL: 'y', GH_TOKEN: 'z' })
    expect(Object.keys(env).sort()).toEqual(['GH_NO_UPDATE_NOTIFIER', 'GH_PROMPT_DISABLED', 'HOME', 'NO_COLOR', 'PATH'])
  })

  test.each([
    ['prose-gate', ['prose-gate', '--rewrite', 'a text', '--language', 'en']],
    ['hdx tools', ['hdx', 'tools']],
    ['hdx query', ['hdx', 'query', 'clickstack_list_sources', '{}', '--env', 'prod']],
    ['otel', ['otel', 'why is it slow', '--since', '1h']],
  ])('agw takes %s', (_, argv) => {
    expect(planRelay('agw', argv).kind).toBe('run')
  })
})

describe('make verify of a lead on another machine', () => {
  test('runs in the twin through the request runner, and its red exit code is what the lead reads', async () => {
    writeFileSync(join(twin, 'Makefile'), 'verify:\n\t@pwd\n\t@exit 3\nverify-tablet:\n\t@true\n')
    const requests = leadRequests({
      checkouts: {
        twin: async () => ok({ path: twin, head: '1234567' }),
        giveBack: async () => err(portError('gone', 'a verify writes nothing back')),
      },
      // runs it to its end, as the terminal would in its own time
      terminals: {
        run: async ({ argv, cwd, env }) => {
          await Bun.spawn(argv, { cwd, env: { ...env, PATH: '/usr/bin:/bin' } }).exited
          return ok(undefined)
        },
        live: async () => ok(false),
      },
      files: leadRequestFiles(join(base, 'data')),
      attempt: async () => ok({ host: 'vps', repoPath: repo, branch: 'factory/7-1' } as unknown as LeadAttempt),
      agentToken: 'agent-token',
      apiUrl: undefined,
      factoryBin: 'factory',
      path: '/usr/bin:/bin',
      now: () => new Date(),
    })
    const lead = { issue: 'issue_7' as IssueId, attempt: 1, repo: 'proj' }

    const refusedTarget = await requests.start(lead, { kind: 'verify', flags: ['deploy'], head: '1234567' })
    expect(refusedTarget.ok).toBe(false)

    const elsewhere = await requests.start(lead, { kind: 'verify', flags: ['verify'], head: 'abcdef0' })
    expect(elsewhere.ok).toBe(false)

    const asked = await requests.start(lead, { kind: 'verify', flags: ['verify'], head: '1234567' })
    if (!asked.ok) throw new Error(asked.error.detail)
    const read = await requests.log(lead, 'verify', asked.value.id, 0)
    if (!read.ok) throw new Error(read.error.detail)
    expect(read.value.running).toBe(false)
    expect(read.value.exit).not.toBe(0)
    expect(Buffer.from(read.value.data, 'base64').toString()).toContain(twin)
  })
})
