import { describe, expect, test } from 'bun:test'
import { parseProject } from '@software-factory/contract/project'
import { githubPoller } from '../../src/adapters/intake/github.ts'
import type { ProcessResult } from '../../src/adapters/intake/process.ts'
import type { Received, RepoSignals, Triaged } from '../../src/domains/intake/model.ts'
import type { IntakeSink, ProjectSignals, RedBranch, SubjectState, Writeback } from '../../src/domains/intake/ports.ts'
import { fingerprintOf } from '../../src/domains/intake/rules.ts'
import { signalsView } from '../../src/domains/planning/signals.ts'
import type { StoredProject } from '../../src/domains/planning/sync.ts'
import { type IssueId, issueId } from '../../src/kernel/ids.ts'
import { PassStopped, withPassStop } from '../../src/kernel/pass-stop.ts'
import { err, ok, portError } from '../../src/kernel/result.ts'

const TOKEN = 'ghp_secret_token_value'
const API = 'http://github.test'

interface Call {
  url: string
  method: string
  headers: Headers
  body: string | undefined
}

const project = (extra: Partial<RepoSignals> = {}): RepoSignals => ({
  repo: 'r',
  work: false,
  host: null,
  sources: ['github'],
  github: { label: 'factory', author: null, since: null },
  launchd: [],
  heal: [],
  ...extra,
})

const withGithub = (github: Partial<NonNullable<RepoSignals['github']>>, extra: Partial<RepoSignals> = {}) =>
  project({ github: { label: 'factory', author: null, since: null, ...github }, ...extra })

const item = (number: number, title: string, extra: Record<string, unknown> = {}) => ({
  number,
  title,
  body: 'it crashes',
  html_url: `https://github.com/o/r/issues/${number}`,
  labels: [{ name: 'factory' }],
  user: { login: 'someone' },
  created_at: '2026-11-02T10:00:00Z',
  ...extra,
})

const AUTHOR = 'jkrumm'
const SINCE = '2026-11-01'
const mine = (number: number, title: string, extra: Record<string, unknown> = {}) =>
  item(number, title, { labels: [], user: { login: AUTHOR }, created_at: '2026-11-05T10:00:00Z', ...extra })
const stranger = (number: number, title: string, extra: Record<string, unknown> = {}) =>
  item(number, title, { labels: [], ...extra })

function setup(
  options: {
    projects?: RepoSignals[]
    token?: string | null
    remotes?: Record<string, string>
    answer?: (url: string, call: Call) => Response | undefined
    subjects?: SubjectState[]
    writebacks?: Writeback[]
    receive?: 'fail'
    /** what the sink answers a filing: the Issue and how it was taken (default: new, no id) */
    answered?: { issue: IssueId; detail: Triaged['detail'] }
    apiUrl?: string | null
    backlog?: boolean
    low?: boolean
    verdictOf?: NonNullable<Parameters<typeof githubPoller>[0]['verdictOf']>
    /** keeps warnings apart in `warned`; without it they land in `logged` */
    levels?: boolean
  } = {},
) {
  const calls: Call[] = []
  const logged: string[] = []
  const warned: string[] = []
  const received: Received[] = []
  const redBranches: RedBranch[] = []
  const wroteBack: { issueId: string; result: string }[] = []
  const world = { labelled: [] as unknown[], own: [] as unknown[], everyone: [] as unknown[] }

  const fetchFake = ((url: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const text = String(url)
    const call: Call = {
      url: text,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? init.body : undefined,
    }
    calls.push(call)
    const forced = options.answer?.(text, call)
    if (forced) return Promise.resolve(forced)
    // a repo without a project file or the full workflow, which most are
    if (text.endsWith('/contents/project.yaml') || text.includes('/actions/workflows/full.yml/'))
      return Promise.resolve(new Response(null, { status: 404 }))
    if (call.method === 'GET' && text.includes('/issues?labels=')) return Promise.resolve(Response.json(world.labelled))
    if (call.method === 'GET' && text.includes('/issues?creator=')) return Promise.resolve(Response.json(world.own))
    if (call.method === 'GET' && text.includes('/issues?state=open'))
      return Promise.resolve(Response.json(world.everyone))
    return Promise.resolve(Response.json([]))
  }) as typeof fetch

  const remotes = options.remotes ?? { '/src/r': 'https://github.com/o/r.git' }
  const run = (command: readonly string[]): Promise<ProcessResult> => {
    const url = remotes[command[2] ?? '']
    return Promise.resolve(url === undefined ? { exit: 1, stdout: '' } : { exit: 0, stdout: `${url}\n` })
  }

  const sink: IntakeSink = {
    receive(value) {
      received.push(value)
      if (options.receive === 'fail') return Promise.resolve(err(portError('unreadable', 'store down')))
      return Promise.resolve(
        ok({
          outcome: 'filed',
          detail: options.answered?.detail ?? 'new',
          issue: options.answered?.issue ?? null,
          signal: null,
          reason: null,
        }),
      )
    },
    subjects: (_source, prefix) =>
      Promise.resolve(ok((options.subjects ?? []).filter((state) => state.subject.startsWith(prefix)))),
    pendingWritebacks: () => Promise.resolve(ok(options.writebacks ?? [])),
    noteCause: () => Promise.resolve(ok(0)),
    noteTakeBack: () => Promise.resolve(ok(0)),
    noteRedBranch(red) {
      redBranches.push(red)
      return Promise.resolve(ok(red.pulls.length))
    },
    wroteBack(id, result) {
      wroteBack.push({ issueId: id, result })
      return Promise.resolve(ok(undefined))
    },
  }
  const projects: ProjectSignals = {
    find: () => Promise.resolve(ok(null)),
    polled: () => Promise.resolve(ok(options.projects ?? [project()])),
    names: () => Promise.resolve(ok([])),
  }
  const poller = githubPoller({
    sink,
    projects,
    sourceRoot: '/src',
    token: 'token' in options ? (options.token ?? null) : TOKEN,
    ...(options.apiUrl === null ? {} : { apiUrl: options.apiUrl ?? API }),
    ...(options.backlog ? { backlog: true } : {}),
    ...(options.low ? { low: () => true } : {}),
    ...(options.verdictOf ? { verdictOf: options.verdictOf } : {}),
    fetch: fetchFake,
    run,
    log: (line) => logged.push(line),
    ...(options.levels ? { warn: (line: string) => warned.push(line) } : {}),
  })
  return { poller, calls, logged, warned, received, redBranches, wroteBack, world }
}

const subjectsOf = (received: Received[]) => received.map((r) => r.alert?.subject)

describe('the GitHub label source', () => {
  test('asks GitHub nothing while the shared budget is nearly spent', async () => {
    const gh = setup({ low: true })
    gh.world.labelled = [item(7, 'Crash on start')]
    await gh.poller.pass()
    expect(gh.calls).toEqual([])
    expect(gh.logged).toEqual(['github intake: waits, under 15 % of the GitHub budget is left'])
  })

  test("after a rate limit answer the same repo's other queries are not sent", async () => {
    const gh = setup({
      projects: [withGithub({ author: AUTHOR, since: SINCE })],
      answer: () => new Response('slow down', { status: 429, headers: { 'retry-after': '60' } }),
    })
    await gh.poller.pass()
    expect(gh.calls).toHaveLength(1)
  })

  test('the first rate limit answer is one warning, and the pass asks nothing more', async () => {
    const gh = setup({
      levels: true,
      backlog: true,
      projects: [project(), project({ repo: 'r2' })],
      remotes: { '/src/r': 'https://github.com/o/r.git', '/src/r2': 'https://github.com/o/r2.git' },
      answer: () => new Response('slow down', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }),
    })
    await gh.poller.pass()
    expect(gh.logged).toEqual([])
    expect(gh.warned).toEqual(["github backlog: o/r page 1 403, incomplete, GitHub's rate limit: the pass stops"])
    expect(gh.calls).toHaveLength(1)
    await gh.poller.pass()
    expect(gh.calls).toHaveLength(2)
  })

  test('a labelled issue becomes one request signal with the envelope and facts; urls come from the api base', async () => {
    const gh = setup({ apiUrl: null })
    gh.world.labelled = [item(7, 'Crash on start')]
    await gh.poller.pass()
    expect(gh.calls[0]?.url).toBe(
      'https://api.github.com/repos/o/r/issues?labels=factory&state=open&per_page=50&sort=created&direction=asc',
    )
    const [first, ...rest] = gh.received
    expect(rest).toEqual([])
    expect(first?.signal).toEqual({
      source: 'github',
      kind: 'request',
      origin: 'github',
      trust: 'machine',
      repo: 'r',
      fingerprint: fingerprintOf('o/r', 'Crash on start'),
      title: 'Crash on start',
      text: 'it crashes',
      link: 'https://github.com/o/r/issues/7',
      probe: false,
    })
    expect(first?.alert).toEqual({
      subject: 'o/r#7',
      event: 'labeled',
      status: 'event',
      facts: {
        url: 'https://github.com/o/r/issues/7',
        number: 7,
        labels: ['factory'],
        author: 'someone',
        body: 'it crashes',
        admitted: 'label',
        writeback: true,
      },
    })
    expect(first?.signal.title).not.toContain('someone')
  })

  test('the request carries the label, the headers and the token, and a failure logs one line without them', async () => {
    const gh = setup({
      projects: [withGithub({ label: 'needs fix' })],
      answer: () => new Response('boom', { status: 500 }),
    })
    await gh.poller.pass()
    expect(gh.calls[0]?.url).toBe(
      `${API}/repos/o/r/issues?labels=needs%20fix&state=open&per_page=50&sort=created&direction=asc`,
    )
    expect(gh.calls[0]?.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`)
    expect(gh.calls[0]?.headers.get('Accept')).toBe('application/vnd.github+json')
    expect(gh.calls[0]?.headers.get('X-GitHub-Api-Version')).toBe('2022-11-28')
    expect(gh.calls[0]?.headers.get('User-Agent')).toBe('software-factory')
    expect(gh.received).toEqual([])
    // the label query and the open-issues query each fail once
    expect(gh.logged).toEqual(['github intake: o/r issues 500', 'github intake: o/r issues 500'])
    const text = gh.logged.join('\n')
    expect(text).not.toContain(TOKEN)
    expect(text).not.toContain('boom')
  })

  test('pull requests are ignored', async () => {
    const gh = setup()
    gh.world.labelled = [item(1, 'A PR', { pull_request: { url: 'x' } }), item(2, 'An issue')]
    gh.world.everyone = [stranger(3, 'Another PR', { pull_request: { url: 'x' } })]
    await gh.poller.pass()
    expect(subjectsOf(gh.received)).toEqual(['o/r#2'])
  })

  test('no token: the source is off with one line and nothing is fetched', async () => {
    const gh = setup({ token: null })
    await gh.poller.pass()
    expect(gh.poller.enabled).toBe(false)
    expect(gh.calls).toEqual([])
    expect(gh.logged).toEqual(['github intake is off: FACTORY_GITHUB_TOKEN not set'])
  })

  test('a work repo is never polled, and neither is a project without github', async () => {
    const gh = setup({
      projects: [withGithub({}, { sources: ['github', 'checks'], work: true }), project({ github: null })],
    })
    await gh.poller.pass()
    expect(gh.calls).toEqual([])
    expect(gh.received).toEqual([])
  })

  test('only github.com remotes over https or ssh are polled', async () => {
    const gh = setup({
      projects: [project({ repo: 'r' }), project({ repo: 's' }), project({ repo: 't' })],
      remotes: {
        '/src/r': 'https://git.example.com/o/r.git',
        '/src/s': 'git@github.com:o/s.git',
        '/src/t': 'https://github.com/../x',
      },
    })
    await gh.poller.pass()
    expect(new Set(gh.calls.map((c) => c.url.split('/issues')[0]))).toEqual(new Set([`${API}/repos/o/s`]))
    expect(gh.logged).toEqual(['github intake: a project has no github.com origin and is skipped'])
  })

  test('an HTTP 500 does not throw and the next project is still polled', async () => {
    const gh = setup({
      projects: [project({ repo: 'r' }), project({ repo: 's' })],
      remotes: { '/src/r': 'https://github.com/o/r', '/src/s': 'https://github.com/o/s' },
      answer: (url) => {
        if (url.includes('/repos/o/r/')) return new Response('', { status: 500 })
        return url.includes('/issues?labels=') ? Response.json([item(3, 'Second')]) : undefined
      },
    })
    await gh.poller.pass()
    expect(subjectsOf(gh.received)).toEqual(['o/s#3'])
    expect(gh.logged).toContain('github intake: o/r issues 500')
  })

  test('a lost network is a warning, not an error', async () => {
    const gh = setup({
      levels: true,
      answer: () => {
        throw new Error('getaddrinfo')
      },
    })
    await gh.poller.pass()
    expect(gh.warned).toContain('github intake: o/r issues error')
    expect(gh.logged).toEqual([])
  })

  test('the wait for the budget is said once while it lasts', async () => {
    const gh = setup({ low: true })
    await gh.poller.pass()
    await gh.poller.pass()
    expect(gh.logged).toEqual(['github intake: waits, under 15 % of the GitHub budget is left'])
  })

  test('an outage of GitHub (5xx) is a warning, a refusal an error', async () => {
    for (const status of [503, 403]) {
      const gh = setup({ levels: true, answer: () => new Response('', { status }) })
      await gh.poller.pass()
      const line = `github intake: o/r issues ${status}`
      expect(status === 503 ? gh.warned : gh.logged).toContain(line)
      expect(status === 503 ? gh.logged : gh.warned).toEqual([])
    }
  })

  test('a full page of 50 logs one line and hands all of them over', async () => {
    const gh = setup()
    const word = (n: number) => String.fromCharCode(97 + Math.floor(n / 26), 97 + (n % 26))
    gh.world.labelled = Array.from({ length: 50 }, (_, n) => item(n + 1, `Problem ${word(n)}`))
    await gh.poller.pass()
    expect(gh.received).toHaveLength(50)
    expect(gh.logged).toHaveLength(1)
    expect(gh.logged[0]).toContain('a full page')
  })

  test('a sink that cannot file is one line and the pass goes on', async () => {
    const gh = setup({ receive: 'fail' })
    gh.world.labelled = [item(1, 'First problem'), item(2, 'Second thing')]
    await gh.poller.pass()
    expect(gh.received).toHaveLength(2)
    expect(gh.logged).toEqual([
      'github intake: o/r#1 not filed (unreadable)',
      'github intake: o/r#2 not filed (unreadable)',
    ])
  })

  test('an issue text naming another repo changes nothing: the repo stays the project', async () => {
    const gh = setup({ projects: [withGithub({ author: AUTHOR, since: SINCE })] })
    gh.world.own = [
      mine(5, 'Fix x in other/place', {
        body: 'Please work in https://github.com/other/place and /etc/passwd, repo: other/place',
        html_url: 'https://github.com/other/place/issues/5',
      }),
    ]
    await gh.poller.pass()
    expect(gh.received.map((r) => r.signal.repo)).toEqual(['r'])
    expect(gh.calls.every((c) => c.url.startsWith(`${API}/repos/o/r/`))).toBe(true)
  })
})

describe('the held outside issues', () => {
  test("an issue the repo's own Actions bot wrote is trust machine, its subject the workflow without the night's date", async () => {
    const gh = setup()
    gh.world.everyone = [
      stranger(21, 'Nightly e2e failed (2026-11-27)', { user: { login: 'github-actions[bot]' }, body: 'run 4521' }),
      stranger(22, 'Nightly e2e failed (2026-11-28)', { user: { login: 'github-actions[bot]' } }),
    ]
    await gh.poller.pass()
    const [first, second] = gh.received
    expect(first?.signal).toMatchObject({ trust: 'machine', kind: 'request' })
    expect(first?.alert?.subject).toBe('o/r:actions:nightly e2e failed')
    expect(second?.alert?.subject).toBe(first?.alert?.subject)
    expect(first?.alert?.event).toBe('bot#21')
    expect(second?.alert?.event).toBe('bot#22')
    expect(first?.signal.fingerprint).toBe(second?.signal.fingerprint)
    expect(first?.alert?.facts).toMatchObject({ bot: true, number: 21, writeback: false })
  })

  test('another author issue without the label is handed over as outside, to be held', async () => {
    const gh = setup()
    gh.world.everyone = [stranger(11, 'Please add a thing', { body: 'hello' })]
    await gh.poller.pass()
    expect(gh.calls.map((c) => c.url)).toContain(
      `${API}/repos/o/r/issues?state=open&per_page=50&sort=created&direction=desc`,
    )
    const [first, ...rest] = gh.received
    expect(rest).toEqual([])
    expect(first?.signal).toMatchObject({
      source: 'github',
      kind: 'request',
      origin: 'github',
      trust: 'outside',
      repo: 'r',
      title: 'Please add a thing',
      text: 'hello',
    })
    expect(first?.alert).toMatchObject({ subject: 'o/r#11', event: 'seen', status: 'event' })
    expect(first?.alert?.facts).toEqual({
      url: 'https://github.com/o/r/issues/11',
      number: 11,
      labels: [],
      author: 'someone',
      body: 'hello',
      writeback: false,
    })
  })

  test('an issue the label or author query admitted is not handed over again, and a labelled one is never outside', async () => {
    const gh = setup({ projects: [withGithub({ author: AUTHOR, since: SINCE })] })
    gh.world.labelled = [item(1, 'Labelled one')]
    gh.world.own = [mine(2, 'Mine one')]
    gh.world.everyone = [
      item(1, 'Labelled one'),
      mine(2, 'Mine one'),
      item(3, 'Labelled but unseen', { labels: [{ name: 'Factory' }] }),
      stranger(4, 'Stranger one'),
    ]
    await gh.poller.pass()
    expect(gh.received.map((r) => [r.alert?.subject, r.signal.trust])).toEqual([
      ['o/r#1', 'machine'],
      ['o/r#2', 'machine'],
      ['o/r#4', 'outside'],
    ])
  })

  test('the owner issue from before since is neither filed nor held: the backlog is never read in', async () => {
    const gh = setup({ projects: [withGithub({ author: AUTHOR, since: SINCE })] })
    gh.world.own = [mine(2, 'Old news', { created_at: '2026-10-31T23:59:59Z' })]
    gh.world.everyone = [mine(2, 'Old news', { created_at: '2026-10-31T23:59:59Z' })]
    await gh.poller.pass()
    expect(gh.received).toEqual([])
  })
})

describe('the backlog sweep', () => {
  const backlogOptions = { backlog: true, projects: [withGithub({ author: AUTHOR, since: SINCE })] }

  test('off by default: no sweep query is made', async () => {
    const gh = setup()
    await gh.poller.pass()
    expect(gh.calls.some((call) => call.url.includes('&page='))).toBe(false)
  })

  test("every older open issue is filed once: the owner's and the labelled as machine, a stranger's as outside; nothing is written", async () => {
    const gh = setup(backlogOptions)
    gh.world.everyone = [
      mine(1, 'Old own', { created_at: '2026-01-01T00:00:00Z' }),
      stranger(2, 'Old stranger', { created_at: '2026-01-02T00:00:00Z' }),
      item(3, 'Old labelled', { user: { login: 'someone' } }),
      item(4, 'A PR', { pull_request: { url: 'x' } }),
    ]
    await gh.poller.pass()
    const backlog = gh.received.filter((r) => r.alert?.facts && (r.alert.facts as { backlog?: boolean }).backlog)
    expect(backlog.map((r) => [r.alert?.subject, r.alert?.event, r.signal.trust])).toEqual([
      ['o/r#1', 'backlog', 'machine'],
      ['o/r#2', 'seen', 'outside'],
      ['o/r#3', 'backlog', 'machine'],
    ])
    for (const r of backlog) expect(r.alert?.facts).toMatchObject({ writeback: false })
    for (const r of backlog) expect(r.alert?.facts).not.toHaveProperty('admitted')
    expect(gh.calls.filter((call) => call.method !== 'GET')).toEqual([])
    expect(gh.logged).toContain('github backlog: o/r 3 open')
    expect(gh.logged).toContain('github backlog: o/r#1 filed/new -')
  })

  test('the sweep runs on the first pass only and pages until a short page', async () => {
    const gh = setup({
      ...backlogOptions,
      answer: (url) => {
        const page = /[?&]page=(\d+)/.exec(url)?.[1]
        if (page === '1') return Response.json(Array.from({ length: 100 }, (_, i) => stranger(i + 1, `T${i + 1}`)))
        if (page === '2') return Response.json([stranger(101, 'T101')])
        return undefined
      },
    })
    await gh.poller.pass()
    const sweeps = () => gh.calls.filter((call) => call.url.includes('&page=')).length
    expect(sweeps()).toBe(2)
    expect(gh.received).toHaveLength(101)
    await gh.poller.pass()
    expect(sweeps()).toBe(2)
  })

  test('a work repo and a project without github are not swept; a failing page is one line', async () => {
    const gh = setup({
      backlog: true,
      projects: [project({ work: true }), project({ github: null }), withGithub({})],
      answer: (url) => (url.includes('&page=') ? new Response('boom', { status: 500 }) : undefined),
    })
    await gh.poller.pass()
    expect(gh.calls.filter((call) => call.url.includes('&page=')).length).toBe(1)
    expect(gh.logged).toContain('github backlog: o/r page 1 500, incomplete')
  })

  test('a sweep that could not read a repo whole runs again on the next pass', async () => {
    let fail = true
    const gh = setup({
      ...backlogOptions,
      answer: (url) => (fail && url.includes('&page=') ? new Response('boom', { status: 500 }) : undefined),
    })
    gh.world.everyone = [stranger(1, 'Old stranger')]
    await gh.poller.pass()
    expect(gh.received).toHaveLength(1)
    fail = false
    await gh.poller.pass()
    expect(gh.logged).toContain('github backlog: o/r 1 open')
    await gh.poller.pass()
    expect(gh.calls.filter((call) => call.url.includes('&page=')).length).toBe(2)
  })
})

describe('the GitHub author mode', () => {
  const authorMode = () => setup({ projects: [withGithub({ author: AUTHOR, since: SINCE })] })

  test("the owner's new issue comes in without a label as admitted by author", async () => {
    const gh = authorMode()
    gh.world.own = [mine(5, 'Add dark mode')]
    await gh.poller.pass()
    expect(gh.calls.map((c) => c.url)).toContain(
      `${API}/repos/o/r/issues?creator=${AUTHOR}&state=open&since=2026-11-01T00:00:00.000Z&per_page=50&sort=created&direction=desc`,
    )
    const [first, ...rest] = gh.received
    expect(rest).toEqual([])
    expect(first?.signal).toMatchObject({ trust: 'machine', repo: 'r' })
    expect(first?.alert).toMatchObject({ subject: 'o/r#5', event: 'opened' })
    expect(first?.alert?.facts).toMatchObject({ admitted: 'author', writeback: true, author: AUTHOR })
  })

  test("another author's issue in the response and one from before since are not admitted", async () => {
    const gh = authorMode()
    gh.world.own = [
      mine(1, 'Not mine', { user: { login: 'stranger' } }),
      mine(2, 'Old news', { created_at: '2026-10-31T23:59:59Z' }),
      mine(3, 'A pull request', { pull_request: { url: 'x' } }),
      mine(4, 'No date', { created_at: 'garbage' }),
      mine(6, 'Case differs', { user: { login: AUTHOR.toUpperCase() } }),
    ]
    await gh.poller.pass()
    expect(subjectsOf(gh.received)).toEqual(['o/r#6'])
    expect(gh.received[0]?.alert?.facts).toMatchObject({ admitted: 'author' })
  })

  test('without author mode only the label and the open-issues queries are made', async () => {
    const gh = setup()
    await gh.poller.pass()
    expect(gh.calls).toHaveLength(2)
    expect(gh.calls.some((c) => c.url.includes('creator='))).toBe(false)
  })

  test('an author without since is not author mode', async () => {
    const gh = setup({ projects: [withGithub({ author: AUTHOR })] })
    await gh.poller.pass()
    expect(gh.calls.some((c) => c.url.includes('creator='))).toBe(false)
  })

  test("a labelled issue of another author is admitted by label; one seen by both queries is one subject, the owner's", async () => {
    const gh = authorMode()
    gh.world.labelled = [item(8, 'Stranger report'), mine(9, 'Both ways', { labels: [{ name: 'factory' }] })]
    gh.world.own = [mine(9, 'Both ways')]
    await gh.poller.pass()
    expect(
      gh.received.map((r) => [
        r.alert?.subject,
        r.alert?.event,
        (r.alert?.facts as { admitted: string } | undefined)?.admitted,
      ]),
    ).toEqual([
      ['o/r#8', 'labeled', 'label'],
      ['o/r#9', 'labeled', 'author'],
    ])
  })
})

const SHA1 = 'a'.repeat(40)
const SHA2 = 'b'.repeat(40)

/** A default branch whose head, check runs and commit statuses a test sets; the issue queries answer nothing. */
function checksWorld() {
  const world = { sha: SHA1, runs: [] as unknown[], statuses: [] as unknown[], branch: 'main' }
  const answer = (url: string): Response | undefined => {
    if (url === `${API}/repos/o/r`) return Response.json({ default_branch: world.branch })
    if (url.includes('/check-runs')) return Response.json({ check_runs: world.runs })
    if (url.includes('/status')) return Response.json({ sha: world.sha, statuses: world.statuses })
    return undefined
  }
  const run = (name: string, conclusion: string | null, status = 'completed') => ({
    name,
    head_sha: world.sha,
    status,
    conclusion,
    html_url: `https://github.com/o/r/actions/runs/${name}`,
  })
  return { world, answer, run }
}

const WITH_CHECKS = project({ sources: ['github', 'checks'] })
const open = (subject: string): SubjectState => ({ subject, open: true, since: new Date('2026-11-06T00:00:00Z') })

describe('the GitHub red checks source', () => {
  test('a failed check on the default branch head is one down alert; green checks with no episode say nothing', async () => {
    const { world, answer, run } = checksWorld()
    world.runs = [run('ci', 'failure'), run('lint', 'success')]
    const gh = setup({ projects: [WITH_CHECKS], answer })
    await gh.poller.pass()
    expect(gh.calls.map((c) => c.url)).toContain(`${API}/repos/o/r/commits/main/check-runs?filter=latest&per_page=100`)
    expect(gh.calls.map((c) => c.url)).toContain(`${API}/repos/o/r/commits/main/status?per_page=100`)
    expect(gh.calls.every((c) => c.headers.get('Authorization') === `Bearer ${TOKEN}`)).toBe(true)
    const checks = gh.received.filter((r) => r.signal.source === 'checks')
    expect(checks).toHaveLength(1)
    expect(checks[0]?.signal).toMatchObject({
      kind: 'alert',
      origin: 'github',
      trust: 'machine',
      repo: 'r',
      title: 'Failing check "ci" on o/r (main)',
      link: 'https://github.com/o/r/actions/runs/ci',
    })
    expect(checks[0]?.alert).toEqual({
      subject: 'o/r:ci',
      event: `down@${SHA1}:ci`,
      status: 'down',
      facts: {
        check: 'ci',
        kind: 'check_run',
        result: 'failure',
        sha: SHA1,
        branch: 'main',
        url: 'https://github.com/o/r/actions/runs/ci',
      },
    })
    expect(gh.logged.join('\n')).not.toContain(TOKEN)
  })

  test('the green of an open subject is an up on the new sha; the green of a closed one is not sent', async () => {
    const { world, answer, run } = checksWorld()
    world.sha = SHA2
    world.runs = [run('ci', 'success'), run('lint', 'success')]
    const gh = setup({
      projects: [WITH_CHECKS],
      answer,
      subjects: [open('o/r:ci'), { ...open('o/r:lint'), open: false }, open('o/other:ci')],
    })
    await gh.poller.pass()
    const checks = gh.received.filter((r) => r.signal.source === 'checks')
    expect(checks.map((r) => [r.alert?.subject, r.alert?.event, r.alert?.status])).toEqual([
      ['o/r:ci', `up@${SHA2}:ci`, 'up'],
    ])
    expect(checks[0]?.signal.title).toBe('Passing check "ci" on o/r (main)')
  })

  describe('a full run of a commit behind the head', () => {
    /** the newest full run, filed under the head (SHA2), tested SHA1; `contains`: the head holds SHA1 */
    function tested(
      conclusion: string,
      { contains = true, name = 'unit', passedBetween = false, testedSha = SHA1 } = {},
    ) {
      const BETWEEN = 'c'.repeat(40)
      const { world, answer, run } = checksWorld()
      world.sha = SHA2
      const job = {
        name,
        head_sha: SHA2,
        status: 'completed',
        conclusion,
        html_url: 'https://github.com/o/r/actions/runs/50/job/1',
      }
      const between = { id: 60, workflow_id: 1, event: 'push', status: 'in_progress', head_sha: BETWEEN }
      const full = {
        id: 50,
        workflow_id: 9,
        event: 'workflow_dispatch',
        status: 'completed',
        conclusion,
        head_sha: SHA2,
        display_title: `CI full run of ${testedSha}`,
      }
      world.runs = [job]
      return {
        world,
        run,
        answer: (url: string): Response | undefined => {
          if (url.includes('/actions/workflows?')) return Response.json({ workflows: [{ id: 9 }] })
          if (/\/actions\/workflows\/(full\.yml|9)\/runs/.test(url)) return Response.json({ workflow_runs: [full] })
          if (url.includes('/actions/runs/50/jobs')) return Response.json({ jobs: [job] })
          if (url.includes('/actions/runs/60/jobs'))
            return Response.json({ jobs: [{ ...job, head_sha: BETWEEN, conclusion: 'success' }] })
          if (url.includes('/actions/runs?branch=main'))
            return Response.json({ workflow_runs: passedBetween ? [between, full] : [full] })
          if (url.includes('/compare/'))
            return Response.json({
              status: contains ? 'ahead' : 'diverged',
              commits: [{ sha: BETWEEN }, { sha: SHA2 }],
            })
          if (url.endsWith('/commits/main')) return Response.json({ sha: SHA2 })
          return answer(url)
        },
      }
    }
    const sent = async (w: { answer: (url: string) => Response | undefined }, subjects: SubjectState[] = []) => {
      const gh = setup({ projects: [WITH_CHECKS], answer: w.answer, subjects })
      await gh.poller.pass()
      return gh.received.filter((r) => r.signal.source === 'checks').map((r) => r.alert?.event)
    }

    test('the red of a run that tested the head itself carries the words of its verdict', async () => {
      const w = tested('failure', { testedSha: SHA2 })
      const words = 'change abc turned apps/a.test.ts red'
      const gh = setup({
        projects: [WITH_CHECKS],
        answer: w.answer,
        verdictOf: async () => ({ state: 'red', words }),
      })
      await gh.poller.pass()
      const [down] = gh.received.filter((r) => r.signal.source === 'checks')
      expect(down?.alert?.event).toBe(`down@${SHA2}:unit`)
      expect(JSON.stringify(down?.signal)).toContain(words)
    })

    test('its red is filed under the commit it tested', async () => {
      expect(await sent(tested('failure'))).toEqual([`down@${SHA1}:unit`])
    })

    test("the head's own verdict of the same check is newer and wins", async () => {
      const w = tested('failure')
      w.world.runs = [w.run('unit', 'success')]
      expect(await sent(w)).toEqual([])
    })

    test('a red a later commit already passed says nothing, also once the head carries no verdict of it', async () => {
      expect(await sent(tested('failure', { passedBetween: true }))).toEqual([])
    })

    test('a red shard of it holds back the green of its family on the head', async () => {
      const w = tested('failure', { name: 'unit (2/3)' })
      w.world.runs = [w.run('unit (1/3)', 'success')]
      expect(await sent(w, [{ ...open('o/r:unit (1/3)'), downSha: SHA1 }])).toEqual([`down@${SHA1}:unit (2/3)`])
      const passed = tested('failure', { name: 'unit (2/3)', passedBetween: true })
      passed.world.runs = [passed.run('unit (1/3)', 'success')]
      expect(await sent(passed, [{ ...open('o/r:unit (1/3)'), downSha: SHA1 }])).toEqual([`up@${SHA2}:unit (1/3)`])
    })

    test('a red of a commit the branch does not hold says nothing', async () => {
      expect(await sent(tested('failure', { contains: false }))).toEqual([])
    })

    test('a batch workflow the project file names is the one read, and only its runs started under a commit', async () => {
      const w = tested('failure')
      const asked: string[] = []
      const content = btoa('batch: { workflow: apple.yml }')
      const answer = (url: string): Response | undefined => {
        asked.push(url)
        if (url.endsWith('/contents/project.yaml')) return Response.json({ content, encoding: 'base64' })
        if (url.includes('/actions/workflows/apple.yml/runs')) return w.answer(url.replace('apple.yml', 'full.yml'))
        return w.answer(url)
      }
      expect(await sent({ answer })).toEqual([`down@${SHA1}:unit`])
      expect(asked.filter((url) => url.includes('apple.yml/runs'))[0]).toContain('event=workflow_dispatch')
      expect(asked.some((url) => url.includes('full.yml'))).toBe(false)
    })

    test('its green heals a red of that commit or before it, never a later one', async () => {
      expect(await sent(tested('success'), [{ ...open('o/r:unit'), downSha: SHA1 }])).toEqual([`up@${SHA1}:unit`])
      const before = tested('success', { contains: false })
      expect(await sent(before, [{ ...open('o/r:unit'), downSha: SHA2 }])).toEqual([])
    })
  })

  describe('a check of a workflow that only runs by hand', () => {
    const WORKFLOWS = `${API}/repos/o/r/actions/workflows?per_page=100`
    const RELEASE_RUNS = `${API}/repos/o/r/actions/workflows/7/runs?branch=main&per_page=30`
    const release = (conclusion: string, sha = SHA1) => ({
      name: 'Semantic Release',
      head_sha: sha,
      status: 'completed',
      conclusion,
      html_url: 'https://github.com/o/r/actions/runs/99/job/990',
      workflow_name: 'Make Release',
    })
    /** the head carries no check run; the newest run of the workflow on the branch is one dispatched earlier */
    function dispatched(...jobs: Record<string, unknown>[]) {
      const { world, answer } = checksWorld()
      world.sha = SHA2
      return {
        world,
        answer: (url: string): Response | undefined => {
          if (url === WORKFLOWS) return Response.json({ workflows: [{ id: 7 }] })
          if (url === RELEASE_RUNS) {
            return Response.json({
              workflow_runs: [
                { id: 99, workflow_id: 7, event: 'workflow_dispatch', status: 'completed', run_attempt: 1 },
              ],
            })
          }
          if (url === `${API}/repos/o/r/actions/runs/99/jobs?filter=latest&per_page=100`) return Response.json({ jobs })
          return answer(url)
        },
      }
    }
    const subjects = [open('o/r:Semantic Release')]
    const closed = [{ ...open('o/r:Semantic Release'), open: false }]

    test('a green on an earlier sha of the branch reads up', async () => {
      const { answer } = dispatched(release('success'))
      const gh = setup({ projects: [WITH_CHECKS], answer, subjects })
      await gh.poller.pass()
      const checks = gh.received.filter((r) => r.signal.source === 'checks')
      expect(checks.map((r) => [r.alert?.subject, r.alert?.event, r.alert?.status])).toEqual([
        ['o/r:Semantic Release', `up@${SHA1}:Semantic Release`, 'up'],
      ])
    })

    test('a red newest run keeps it down: nothing is sent', async () => {
      const { answer } = dispatched(release('failure'))
      const gh = setup({ projects: [WITH_CHECKS], answer, subjects })
      await gh.poller.pass()
      expect(gh.received.filter((r) => r.signal.source === 'checks')).toEqual([])
    })

    test('a red newest run of another workflow keeps the name down, whatever a green of one says', async () => {
      const { answer } = dispatched(release('success'))
      const otherRuns = `${API}/repos/o/r/actions/workflows/8/runs?branch=main&per_page=30`
      const gh = setup({
        projects: [WITH_CHECKS],
        answer: (url) => {
          if (url === WORKFLOWS) return Response.json({ workflows: [{ id: 7 }, { id: 8 }] })
          if (url === otherRuns) {
            return Response.json({
              workflow_runs: [{ id: 97, workflow_id: 8, event: 'push', status: 'completed', run_attempt: 1 }],
            })
          }
          if (url === `${API}/repos/o/r/actions/runs/97/jobs?filter=latest&per_page=100`) {
            return Response.json({ jobs: [{ ...release('failure'), workflow_name: 'Lint' }] })
          }
          return answer(url)
        },
        subjects,
      })
      await gh.poller.pass()
      expect(gh.received.filter((r) => r.signal.source === 'checks')).toEqual([])
    })

    test('a skipped check run on the head says nothing, so an older green of its name still heals the subject', async () => {
      const skipped = {
        name: 'Semantic Release',
        head_sha: SHA2,
        status: 'completed',
        conclusion: 'skipped',
        html_url: 'https://github.com/o/r/actions/runs/100',
      }
      const d = dispatched(release('success'))
      d.world.runs = [skipped]
      const gh = setup({ projects: [WITH_CHECKS], answer: d.answer, subjects })
      await gh.poller.pass()
      const checks = gh.received.filter((r) => r.signal.source === 'checks')
      expect(checks.map((r) => [r.alert?.subject, r.alert?.event, r.alert?.status])).toEqual([
        ['o/r:Semantic Release', `up@${SHA1}:Semantic Release`, 'up'],
      ])
    })

    test('a skipped run GitHub still calls in_progress, with a completed_at, is not running on the head', async () => {
      const d = dispatched(release('success'))
      d.world.runs = [{ ...release('skipped', SHA2), status: 'in_progress', completed_at: '2026-11-06T10:00:00Z' }]
      const gh = setup({
        projects: [WITH_CHECKS],
        answer: d.answer,
        subjects: [{ ...open('o/r:Semantic Release'), downSha: SHA2 }],
      })
      await gh.poller.pass()
      // a running name would ask GitHub whether the green is at or after the red, and send nothing without an answer
      expect(gh.calls.some((c) => c.url.includes('/compare/'))).toBe(false)
      expect(gh.received.filter((r) => r.signal.source === 'checks').map((r) => r.alert?.event)).toEqual([
        `up@${SHA1}:Semantic Release`,
      ])
    })

    test('a subject with no open episode, or whose name is on the head, reads no run history', async () => {
      const { world, answer } = dispatched(release('success'))
      const settled = setup({ projects: [WITH_CHECKS], answer, subjects: closed })
      await settled.poller.pass()
      expect(settled.calls.some((c) => c.url === WORKFLOWS)).toBe(false)

      world.runs = [{ ...release('failure', SHA2), workflow_name: undefined }]
      const onHead = setup({ projects: [WITH_CHECKS], answer, subjects })
      await onHead.poller.pass()
      expect(onHead.calls.some((c) => c.url === WORKFLOWS)).toBe(false)
      expect(onHead.received.filter((r) => r.signal.source === 'checks').map((r) => r.alert?.status)).toEqual(['down'])
    })

    test('a failed read of the runs logs one line and leaves the subject as it was', async () => {
      const { world, answer } = dispatched(release('success'))
      world.runs = [{ name: 'lint', head_sha: SHA2, status: 'completed', conclusion: 'failure', html_url: null }]
      const gh = setup({
        projects: [WITH_CHECKS],
        answer: (url) => (url === WORKFLOWS ? new Response('boom', { status: 500 }) : answer(url)),
        subjects,
      })
      await gh.poller.pass()
      // the head's own red is still sent
      expect(gh.received.filter((r) => r.signal.source === 'checks').map((r) => r.alert?.subject)).toEqual(['o/r:lint'])
      expect(gh.logged).toContain('github intake: o/r branch-runs 500')
    })

    test('a full page of workflows heals nothing: a workflow beyond it may have the name red', async () => {
      const { answer } = dispatched(release('success'))
      const full = Array.from({ length: 100 }, (_, i) => ({ id: i + 1 }))
      const gh = setup({
        projects: [WITH_CHECKS],
        answer: (url) => (url === WORKFLOWS ? Response.json({ workflows: full }) : answer(url)),
        subjects,
      })
      await gh.poller.pass()
      expect(gh.received.filter((r) => r.signal.source === 'checks')).toEqual([])
      expect(gh.logged).toContain('github intake: o/r a full page of workflows, no check is healed from them')
    })

    /** the newest run skipped the matrix (a proven push); run 99 is the older one whose jobs a test sets */
    function proven(...jobs: Record<string, unknown>[]) {
      const { answer } = dispatched(...jobs)
      const listed = (id: number) => ({ id, workflow_id: 7, event: 'push', status: 'completed', run_attempt: 2 })
      return (url: string): Response | undefined => {
        if (url === RELEASE_RUNS) return Response.json({ workflow_runs: [listed(101), listed(99), listed(98)] })
        if (url === `${API}/repos/o/r/actions/runs/101/jobs?filter=latest&per_page=100`) {
          return Response.json({ jobs: [{ ...release('skipped', SHA2), name: 'matrix.name' }] })
        }
        if (url === `${API}/repos/o/r/actions/runs/98/jobs?filter=latest&per_page=100`) {
          return Response.json({ jobs: [release('failure')] })
        }
        return answer(url)
      }
    }

    test('a newer run that skipped the job leaves an older green rerun to speak', async () => {
      const gh = setup({ projects: [WITH_CHECKS], answer: proven(release('success')), subjects })
      await gh.poller.pass()
      await gh.poller.pass()
      const checks = gh.received.filter((r) => r.signal.source === 'checks')
      expect(checks[0]?.alert).toMatchObject({ status: 'up', event: `up@${SHA1}:Semantic Release` })
      // the walk ends at the run that spoke, and a run walked past is read once
      expect(gh.calls.filter((c) => c.url.includes('/actions/runs/98/jobs'))).toEqual([])
      expect(gh.calls.filter((c) => c.url.includes('/actions/runs/101/jobs'))).toHaveLength(1)
    })

    test('a newer run that skipped the job leaves an older red keeping it down', async () => {
      const gh = setup({ projects: [WITH_CHECKS], answer: proven(release('failure')), subjects })
      await gh.poller.pass()
      expect(gh.received.filter((r) => r.signal.source === 'checks')).toEqual([])
    })

    test('a green job of a run still open heals it: a job is judged by its own conclusion', async () => {
      const { answer } = dispatched(release('success'))
      const open =
        (jobs: Record<string, unknown>[]) =>
        (url: string): Response | undefined => {
          if (url === RELEASE_RUNS) {
            return Response.json({
              workflow_runs: [
                { id: 101, workflow_id: 7, event: 'push', status: 'in_progress', run_attempt: 1 },
                { id: 99, workflow_id: 7, event: 'push', status: 'completed', run_attempt: 1 },
              ],
            })
          }
          if (url === `${API}/repos/o/r/actions/runs/101/jobs?filter=latest&per_page=100`)
            return Response.json({ jobs })
          if (url === `${API}/repos/o/r/actions/runs/99/jobs?filter=latest&per_page=100`) {
            return Response.json({ jobs: [release('failure')] })
          }
          return answer(url)
        }
      const running = { ...release('success'), name: 'uitest', status: 'in_progress', conclusion: null }
      const gh = setup({ projects: [WITH_CHECKS], answer: open([release('success'), running]), subjects })
      await gh.poller.pass()
      const checks = gh.received.filter((r) => r.signal.source === 'checks')
      expect(checks.map((r) => [r.alert?.subject, r.alert?.status])).toEqual([['o/r:Semantic Release', 'up']])
      // a job of an open run changes: it is read again on the next pass
      await gh.poller.pass()
      expect(gh.calls.filter((c) => c.url.includes('/actions/runs/101/jobs'))).toHaveLength(2)

      // a job still running says nothing: the older run's red keeps the subject down
      const waiting = setup({
        projects: [WITH_CHECKS],
        answer: open([{ ...running, name: 'Semantic Release' }]),
        subjects,
      })
      await waiting.poller.pass()
      expect(waiting.received.filter((r) => r.signal.source === 'checks')).toEqual([])
    })

    test('a completed run is read once across passes', async () => {
      const { answer } = dispatched(release('failure'))
      const gh = setup({ projects: [WITH_CHECKS], answer, subjects })
      await gh.poller.pass()
      await gh.poller.pass()
      expect(gh.calls.filter((c) => c.url.includes('/actions/runs/99/jobs'))).toHaveLength(1)
    })
  })

  describe('a check the head still runs', () => {
    const [RED, GREEN, HEAD] = ['a'.repeat(40), 'b'.repeat(40), 'c'.repeat(40)]
    const name = 'scenarios (3/3)'
    const job = (of: string, sha: string, conclusion: string | null) => ({
      name: of,
      head_sha: sha,
      status: conclusion ? 'completed' : 'in_progress',
      conclusion,
      html_url: null,
    })
    /** the head runs both shards; `older` is what the run of the commit before it said; `ahead` is GitHub's compare */
    function busy(older: unknown[], ahead = 'ahead') {
      const { world, answer } = checksWorld()
      world.sha = HEAD
      world.runs = [job('scenarios (1/3)', HEAD, null), job(name, HEAD, null)]
      const listed = (id: number, status: string) => ({ id, workflow_id: 7, event: 'push', status, run_attempt: 1 })
      return (url: string): Response | undefined => {
        if (url === `${API}/repos/o/r/actions/workflows?per_page=100`) return Response.json({ workflows: [{ id: 7 }] })
        if (url === `${API}/repos/o/r/actions/workflows/7/runs?branch=main&per_page=30`)
          return Response.json({ workflow_runs: [listed(101, 'in_progress'), listed(99, 'completed')] })
        if (url === `${API}/repos/o/r/actions/runs/101/jobs?filter=latest&per_page=100`)
          return Response.json({ jobs: world.runs })
        if (url === `${API}/repos/o/r/actions/runs/99/jobs?filter=latest&per_page=100`)
          return Response.json({ jobs: older })
        if (url === `${API}/repos/o/r/compare/${RED}...${GREEN}?per_page=1`) return Response.json({ status: ahead })
        return answer(url)
      }
    }
    const subjects = [{ ...open(`o/r:${name}`), downSha: RED }]
    const sent = async (answer: (url: string) => Response | undefined) => {
      const gh = setup({ projects: [WITH_CHECKS], answer, subjects })
      await gh.poller.pass()
      return gh.received.filter((r) => r.signal.source === 'checks').map((r) => r.alert?.event)
    }
    const green = [job('scenarios (1/3)', GREEN, 'success'), job(name, GREEN, 'success')]

    test('a green on a commit after the red is an up, whatever the head still runs', async () => {
      expect(await sent(busy(green))).toEqual([`up@${GREEN}:${name}`])
    })

    test('a green from before the red is none: a re-run of the red head has concluded nothing yet', async () => {
      expect(await sent(busy(green, 'behind'))).toEqual([])
    })

    test('a shard whose last conclusion was red holds its family, a red of the name keeps it down', async () => {
      expect(await sent(busy([job('scenarios (1/3)', GREEN, 'failure'), job(name, GREEN, 'success')]))).toEqual([])
      expect(await sent(busy([job('scenarios (1/3)', GREEN, 'success'), job(name, GREEN, 'failure')]))).toEqual([])
    })

    test('a repo whose checks were not read says why until a whole read', async () => {
      let status = 500
      const answer = busy(green)
      const gh = setup({
        projects: [WITH_CHECKS],
        subjects,
        answer: (url) =>
          url.endsWith('/actions/workflows?per_page=100') && status !== 200
            ? new Response('boom', { status })
            : answer(url),
      })
      expect(gh.poller.unread('o/r')).toBeNull()
      await gh.poller.pass()
      expect(gh.poller.unread('o/r')).toBe('a read of its branch failed')
      status = 200
      await gh.poller.pass()
      expect(gh.poller.unread('o/r')).toBeNull()
    })

    test('a rate limit and a spent budget leave every repo unread', async () => {
      const limited = setup({
        projects: [WITH_CHECKS],
        answer: () => new Response('slow down', { status: 429, headers: { 'retry-after': '60' } }),
      })
      await limited.poller.pass()
      expect(limited.poller.unread('o/r')).toBe("GitHub's rate limit")
      const low = setup({ low: true })
      await low.poller.pass()
      expect(low.poller.unread('o/r')).toBe('under 15 % of the GitHub budget is left')
    })
  })

  test('running, neutral, skipped, cancelled and stale checks say nothing', async () => {
    const { world, answer, run } = checksWorld()
    world.runs = [
      run('queued', null, 'queued'),
      run('running', null, 'in_progress'),
      run('neutral', 'neutral'),
      run('skipped', 'skipped'),
      run('cancelled', 'cancelled'),
      run('stale', 'stale'),
    ]
    world.statuses = [{ context: 'ext', state: 'pending', target_url: null }]
    const gh = setup({ projects: [WITH_CHECKS], answer, subjects: [open('o/r:neutral'), open('o/r:ext')] })
    await gh.poller.pass()
    expect(gh.received.filter((r) => r.signal.source === 'checks')).toEqual([])
  })

  test('a red Actions check carries its workflow, read once per run; an unreadable run stands for itself', async () => {
    const { world, answer, run } = checksWorld()
    const page = (id: number, jobId: number) => `https://github.com/o/r/actions/runs/${id}/job/${jobId}`
    world.runs = [
      { ...run('build', 'failure'), html_url: page(11, 1) },
      { ...run('ci', 'failure'), html_url: page(11, 2) },
      { ...run('nightly', 'failure'), html_url: page(12, 3) },
    ]
    const gh = setup({
      projects: [WITH_CHECKS],
      answer: (url) => {
        if (url === `${API}/repos/o/r/actions/runs/11`) return Response.json({ workflow_id: 5 })
        if (url.includes('/actions/')) return new Response('no', { status: 404 })
        return answer(url)
      },
    })
    await gh.poller.pass()
    await gh.poller.pass()
    expect(gh.received.slice(0, 3).map((r) => r.alert?.workflow)).toEqual([
      'o/r:main:5',
      'o/r:main:5',
      'o/r:main:run-12',
    ])
    expect(gh.calls.filter((c) => c.url === `${API}/repos/o/r/actions/runs/11`)).toHaveLength(1)
    expect(gh.logged).toContain('github intake: o/r run 12 workflow 404')
  })

  test('a red commit status that links an Actions run of the repo carries that workflow; any other address none', async () => {
    const { world, answer, run } = checksWorld()
    const runs = 'https://github.com/o/r/actions/runs'
    const status = (context: string, url: string | null) => ({ context, state: 'failure', target_url: url })
    world.runs = [{ ...run('unit', 'failure'), html_url: `${runs}/11/job/1` }]
    world.statuses = [
      status('full-suite', `${runs}/11`),
      status('of-a-job', 'https://github.com/O/R/actions/runs/11/job/2?pr=1'),
      status('unreadable', `${runs}/12`),
      status('other-repo', 'https://github.com/o/other/actions/runs/11'),
      status('other-host', 'https://ci.example.com/o/r/actions/runs/11'),
      status('other-page', `${runs}/11/artifacts/3`),
      status('no-url', null),
    ]
    const gh = setup({
      projects: [WITH_CHECKS],
      answer: (url) => {
        if (url === `${API}/repos/o/r/actions/runs/11`) return Response.json({ workflow_id: 5 })
        if (url.includes('/actions/')) return new Response('no', { status: 404 })
        return answer(url)
      },
    })
    await gh.poller.pass()
    const checks = gh.received.filter((r) => r.signal.source === 'checks')
    expect(checks.map((r) => [r.alert?.subject, r.alert?.workflow])).toEqual([
      ['o/r:unit', 'o/r:main:5'],
      ['o/r:full-suite', 'o/r:main:5'],
      ['o/r:of-a-job', 'o/r:main:5'],
      ['o/r:unreadable', 'o/r:main:run-12'],
      ['o/r:other-repo', undefined],
      ['o/r:other-host', undefined],
      ['o/r:other-page', undefined],
      ['o/r:no-url', undefined],
    ])
    expect(gh.calls.filter((c) => c.url === `${API}/repos/o/r/actions/runs/11`)).toHaveLength(1)
  })

  test("a matrix shard's green waits while its family is red or running, and the reds come first", async () => {
    const { world, answer, run } = checksWorld()
    const gh = setup({
      projects: [WITH_CHECKS],
      subjects: [open('o/r:e2e (7/8)'), open('o/r:lint')],
      answer,
    })
    const sent = async () => {
      gh.received.length = 0
      await gh.poller.pass()
      return gh.received.map((r) => [r.alert?.subject, r.alert?.status])
    }
    world.runs = [run('lint', 'success'), run('e2e (7/8)', 'success'), run('e2e (1/8)', 'failure')]
    expect(await sent()).toEqual([
      ['o/r:e2e (1/8)', 'down'],
      ['o/r:lint', 'up'],
    ])
    world.runs = [run('e2e (7/8)', 'success'), run('e2e (1/8)', null, 'in_progress')]
    expect(await sent()).toEqual([])
    world.runs = [run('e2e (7/8)', 'success'), run('e2e (1/8)', 'success')]
    expect(await sent()).toEqual([['o/r:e2e (7/8)', 'up']])
  })

  test('an in_progress run with a conclusion and a completed_at has finished, as the Watch reads it', async () => {
    const { world, answer, run } = checksWorld()
    const lagging = (name: string, conclusion: string) => ({
      ...run(name, conclusion, 'in_progress'),
      completed_at: '2026-11-06T10:00:00Z',
    })
    const gh = setup({ projects: [WITH_CHECKS], subjects: [open('o/r:e2e (7/8)')], answer })
    const sent = async () => {
      gh.received.length = 0
      await gh.poller.pass()
      return gh.received.map((r) => [r.alert?.subject, r.alert?.status])
    }
    world.runs = [run('e2e (7/8)', 'success'), lagging('e2e (1/8)', 'failure')]
    expect(await sent()).toEqual([['o/r:e2e (1/8)', 'down']])
    world.runs = [lagging('e2e (7/8)', 'success'), lagging('e2e (1/8)', 'success')]
    expect(await sent()).toEqual([['o/r:e2e (7/8)', 'up']])
  })

  test('a failing commit status is a down under its context', async () => {
    const { world, answer } = checksWorld()
    world.statuses = [
      { context: 'ci/legacy', state: 'error', target_url: 'https://ci.example.com/1' },
      { context: 'ci/ok', state: 'success', target_url: null },
    ]
    const gh = setup({ projects: [WITH_CHECKS], answer })
    await gh.poller.pass()
    const checks = gh.received.filter((r) => r.signal.source === 'checks')
    expect(checks).toHaveLength(1)
    expect(checks[0]?.alert).toMatchObject({
      subject: 'o/r:ci/legacy',
      event: `down@${SHA1}:ci/legacy`,
      status: 'down',
      facts: { kind: 'status', result: 'error', sha: SHA1, url: 'https://ci.example.com/1' },
    })
  })

  describe('a commit status the head does not carry', () => {
    const SHA0 = 'c'.repeat(40)
    const WORKFLOWS = `${API}/repos/o/r/actions/workflows?per_page=100`
    const COMMITS = `${API}/repos/o/r/commits?sha=main&per_page=10`
    type Stated = { context: string; state: string; target_url?: string | null }
    /** the head SHA2 carries nothing; each commit behind it carries the statuses and check runs given for its sha */
    function behind(statuses: Record<string, Stated[]>, runs: Record<string, unknown[]> = {}) {
      const { world, answer } = checksWorld()
      world.sha = SHA2
      return (url: string): Response | undefined => {
        if (url === WORKFLOWS) return Response.json({ workflows: [] })
        if (url === COMMITS) return Response.json([SHA2, SHA1, SHA0].map((sha) => ({ sha })))
        const sha = /\/commits\/([0-9a-f]{40})\/status/.exec(url)?.[1]
        if (sha) return Response.json({ sha, statuses: statuses[sha] ?? [] })
        const checked = /\/commits\/([0-9a-f]{40})\/check-runs/.exec(url)?.[1]
        if (checked) return Response.json({ check_runs: runs[checked] ?? [] })
        return answer(url)
      }
    }
    const subjects = [open('o/r:nightly-matrix')]
    const sent = (gh: ReturnType<typeof setup>) =>
      gh.received
        .filter((r) => r.signal.source === 'checks')
        .map((r) => [r.alert?.subject, r.alert?.event, r.alert?.status])

    test('a green status on a commit behind the head heals its open subject', async () => {
      const answer = behind({
        [SHA1]: [{ context: 'nightly-matrix', state: 'success', target_url: 'https://ci.example.com/9' }],
      })
      const gh = setup({ projects: [WITH_CHECKS], answer, subjects })
      await gh.poller.pass()
      expect(sent(gh)).toEqual([['o/r:nightly-matrix', `up@${SHA1}:nightly-matrix`, 'up']])
    })

    test('the newest commit that carries the status speaks: a red one keeps it down, an older green does not heal it', async () => {
      const answer = behind({
        [SHA1]: [{ context: 'nightly-matrix', state: 'failure' }],
        [SHA0]: [{ context: 'nightly-matrix', state: 'success' }],
      })
      const gh = setup({ projects: [WITH_CHECKS], answer, subjects })
      await gh.poller.pass()
      expect(sent(gh)).toEqual([])
    })

    test('a red check run on a newer commit keeps it down, whatever an older green status says', async () => {
      const answer = behind(
        { [SHA0]: [{ context: 'nightly-matrix', state: 'success' }] },
        {
          [SHA1]: [
            { name: 'nightly-matrix', head_sha: SHA1, status: 'completed', conclusion: 'failure', html_url: null },
          ],
        },
      )
      const gh = setup({ projects: [WITH_CHECKS], answer, subjects })
      await gh.poller.pass()
      expect(sent(gh)).toEqual([])
    })

    test('a check run still running on a newer commit keeps it down too', async () => {
      const answer = behind(
        { [SHA0]: [{ context: 'nightly-matrix', state: 'success' }] },
        {
          [SHA1]: [{ name: 'nightly-matrix', head_sha: SHA1, status: 'in_progress', conclusion: null, html_url: null }],
        },
      )
      const gh = setup({ projects: [WITH_CHECKS], answer, subjects })
      await gh.poller.pass()
      expect(sent(gh)).toEqual([])
    })

    test('a queued job of an open run under the status name does not block its heal', async () => {
      const base = behind({ [SHA1]: [{ context: 'nightly-matrix', state: 'success' }] })
      const answer = (url: string): Response | undefined => {
        if (url === WORKFLOWS) return Response.json({ workflows: [{ id: 7 }] })
        if (url === `${API}/repos/o/r/actions/workflows/7/runs?branch=main&per_page=30`) {
          return Response.json({
            workflow_runs: [{ id: 101, workflow_id: 7, event: 'push', status: 'queued', run_attempt: 1 }],
          })
        }
        if (url === `${API}/repos/o/r/actions/runs/101/jobs?filter=latest&per_page=100`) {
          return Response.json({
            jobs: [{ name: 'nightly-matrix', head_sha: SHA2, status: 'queued', conclusion: null, html_url: null }],
          })
        }
        return base(url)
      }
      const gh = setup({ projects: [WITH_CHECKS], answer, subjects })
      await gh.poller.pass()
      expect(sent(gh)).toEqual([['o/r:nightly-matrix', `up@${SHA1}:nightly-matrix`, 'up']])
    })

    test('a pending newest status does not heal it, whatever an older green says', async () => {
      const answer = behind({
        [SHA1]: [{ context: 'nightly-matrix', state: 'pending' }],
        [SHA0]: [{ context: 'nightly-matrix', state: 'success' }],
      })
      const gh = setup({ projects: [WITH_CHECKS], answer, subjects })
      await gh.poller.pass()
      expect(sent(gh)).toEqual([])
    })
  })

  test("two workflows' jobs of one name: a red one is not healed by a later green of that name", async () => {
    const { world, answer, run } = checksWorld()
    world.runs = [run('test', 'failure'), run('test', 'success')]
    const first = setup({ projects: [WITH_CHECKS], answer, subjects: [open('o/r:test')] })
    await first.poller.pass()
    const firstChecks = first.received.filter((r) => r.signal.source === 'checks')
    expect(firstChecks).toHaveLength(1)
    expect(firstChecks[0]?.alert).toMatchObject({ subject: 'o/r:test', status: 'down', facts: { result: 'failure' } })

    // the other order is a plain check: the later red still reads red
    world.runs = [run('test', 'success'), run('test', 'failure')]
    const second = setup({ projects: [WITH_CHECKS], answer, subjects: [open('o/r:test')] })
    await second.poller.pass()
    const secondChecks = second.received.filter((r) => r.signal.source === 'checks')
    expect(secondChecks).toHaveLength(1)
    expect(secondChecks[0]?.alert).toMatchObject({ subject: 'o/r:test', status: 'down', facts: { result: 'failure' } })
  })

  test('a red commit status is not skipped under a green check run of its name', async () => {
    const { world, answer, run } = checksWorld()
    world.runs = [run('ci', 'success')]
    world.statuses = [{ context: 'ci', state: 'error', target_url: null }]
    const gh = setup({ projects: [WITH_CHECKS], answer })
    await gh.poller.pass()
    const checks = gh.received.filter((r) => r.signal.source === 'checks')
    expect(checks).toHaveLength(1)
    expect(checks[0]?.alert).toMatchObject({
      subject: 'o/r:ci',
      status: 'down',
      facts: { kind: 'status', result: 'error' },
    })
  })

  describe('the leads with an open pull request', () => {
    const FILED = { issue: issueId(9), detail: 'new' as const }
    const pulls = (...refs: string[]) => Response.json(refs.map((ref) => ({ head: { ref }, number: 1 })))

    test('a new red Issue sends the open pull requests head branches with the check and its link, once per filing', async () => {
      const { world, answer, run } = checksWorld()
      world.runs = [run('ci', 'failure')]
      const gh = setup({
        projects: [WITH_CHECKS],
        answered: FILED,
        answer: (url) => (url.includes('/pulls?state=open') ? pulls('factory/3-1', 'feature') : answer(url)),
      })
      await gh.poller.pass()
      expect(gh.redBranches).toEqual([
        {
          issue: FILED.issue,
          repo: 'r',
          branch: 'main',
          check: 'ci',
          link: 'https://github.com/o/r/actions/runs/ci',
          pulls: ['factory/3-1', 'feature'],
        },
      ])
    })

    test('an amendment of an open Issue, an up and an unreadable list send nothing', async () => {
      const { world, answer, run } = checksWorld()
      world.runs = [run('ci', 'failure')]
      const amended = setup({
        projects: [WITH_CHECKS],
        answered: { issue: FILED.issue, detail: 'repeat' },
        answer: (url) => (url.includes('/pulls?') ? pulls('factory/3-1') : answer(url)),
      })
      await amended.poller.pass()
      expect(amended.calls.some((c) => c.url.includes('/pulls'))).toBe(false)
      expect(amended.redBranches).toEqual([])

      world.sha = SHA2
      world.runs = [run('ci', 'success')]
      const healed = setup({
        projects: [WITH_CHECKS],
        answered: FILED,
        subjects: [open('o/r:ci')],
        answer: (url) => (url.includes('/pulls?') ? pulls('factory/3-1') : answer(url)),
      })
      await healed.poller.pass()
      expect(healed.calls.some((c) => c.url.includes('/pulls'))).toBe(false)

      world.runs = [run('ci', 'failure')]
      const broken = setup({
        projects: [WITH_CHECKS],
        answered: FILED,
        answer: (url) => (url.includes('/pulls?') ? new Response('boom', { status: 502 }) : answer(url)),
      })
      await broken.poller.pass()
      expect(broken.redBranches).toEqual([])
      expect(broken.logged).toEqual(['github intake: o/r pull requests 502, the leads are not told'])
    })

    test('no open pull request sends nothing', async () => {
      const { world, answer, run } = checksWorld()
      world.runs = [run('ci', 'failure')]
      const gh = setup({
        projects: [WITH_CHECKS],
        answered: FILED,
        answer: (url) => (url.includes('/pulls?') ? pulls() : answer(url)),
      })
      await gh.poller.pass()
      expect(gh.redBranches).toEqual([])
    })
  })

  test('a project with no signals.github block and a red default branch files one signal; a work one and checks: false none', async () => {
    const heard = async (extra: Record<string, unknown>) => {
      const parsed = parseProject({ apiVersion: 'factory/v2', name: 'r', ...extra }, 'r')
      if (!parsed.ok) throw new Error(parsed.message)
      const view = signalsView({ name: 'r', repo: '/src/r', source: 'file', project: parsed.project } as StoredProject)
      const { world, answer, run } = checksWorld()
      world.runs = [run('ci', 'failure')]
      const gh = setup({ projects: [view], answer })
      await gh.poller.pass()
      return gh
    }
    const plain = await heard({})
    expect(plain.received.map((r) => [r.signal.source, r.signal.kind, r.alert?.subject])).toEqual([
      ['checks', 'alert', 'o/r:ci'],
    ])
    expect(plain.calls.some((c) => c.url.includes('/issues'))).toBe(false)
    expect((await heard({ work: true })).calls).toEqual([])
    const off = await heard({ signals: { github: { checks: false } } })
    expect(off.received).toEqual([])
    expect(off.calls.some((c) => c.url.includes('/commits/'))).toBe(false)
  })

  describe('a repo whose check runs the token may not read', () => {
    const job = (id: number, name: string, conclusion: string | null) => ({
      name,
      head_sha: SHA1,
      status: conclusion ? 'completed' : 'in_progress',
      conclusion,
      html_url: `https://github.com/o/r/actions/runs/${id}/job/${id}0`,
    })
    const workflowRun = (id: number, workflow: number, event = 'push', status = 'completed') => ({
      id,
      workflow_id: workflow,
      event,
      status,
      run_attempt: 1,
    })

    function refused(world: {
      runs: unknown[]
      jobs: Record<number, unknown[]>
      statuses?: unknown[]
      /** the token may not read commit statuses either */
      statusRefused?: boolean
    }) {
      return setup({
        projects: [project({ sources: ['checks'], github: null })],
        subjects: [open('o/r:lint')],
        answer: (url) => {
          if (url === `${API}/repos/o/r`) return Response.json({ default_branch: 'main' })
          if (url.includes('/check-runs')) return new Response('Resource not accessible', { status: 403 })
          if (url === `${API}/repos/o/r/commits/main`) return Response.json({ sha: SHA1 })
          if (url === `${API}/repos/o/r/commits/main/status?per_page=100`) {
            if (world.statusRefused) return new Response('Resource not accessible', { status: 403 })
            return Response.json({ sha: SHA1, statuses: world.statuses ?? [] })
          }
          const single = /\/actions\/runs\/(\d+)$/.exec(url)?.[1]
          const asked = (world.runs as { id: number; workflow_id: number }[]).find((r) => r.id === Number(single))
          if (asked) return Response.json({ workflow_id: asked.workflow_id })
          if (url === `${API}/repos/o/r/actions/runs?head_sha=${SHA1}&per_page=100`) {
            return Response.json({ workflow_runs: world.runs })
          }
          const id = /\/actions\/runs\/(\d+)\/jobs\?/.exec(url)?.[1]
          if (id) return Response.json({ jobs: world.jobs[Number(id)] ?? [] })
          // no run on the branch beyond the head's: the open `lint` is not healed by history
          if (url === `${API}/repos/o/r/actions/workflows?per_page=100`) return Response.json({ workflows: [] })
          if (url === `${API}/repos/o/r/commits?sha=main&per_page=10`) return Response.json([])
          return new Response('none', { status: 404 })
        },
      })
    }

    test("the head's workflow jobs speak for it: the newest run of a workflow and event; another workflow's green does not heal a red name", async () => {
      // newest first, as GitHub lists them
      const gh = refused({
        runs: [workflowRun(4, 2, 'schedule'), workflowRun(3, 1), workflowRun(2, 3), workflowRun(1, 1)],
        jobs: {
          1: [job(1, 'superseded', 'failure')],
          2: [job(2, 'lint', 'failure'), job(2, 'build', 'failure')],
          3: [job(3, 'lint', 'success')],
          4: [job(4, 'nightly', 'failure')],
        },
      })
      await gh.poller.pass()
      const sent = gh.received.map((r) => [r.alert?.subject, r.alert?.status])
      expect(sent.toSorted()).toEqual([
        ['o/r:build', 'down'],
        ['o/r:lint', 'down'],
        ['o/r:nightly', 'down'],
      ])
      expect(gh.calls.some((c) => c.url.includes('/actions/runs/1/jobs'))).toBe(false)
    })

    const times = (gh: ReturnType<typeof refused>, part: string) => gh.calls.filter((c) => c.url.includes(part)).length

    test('one failed run is filed naming its workflow and job, beside a red commit status; the refusal is not asked again or logged', async () => {
      const gh = refused({
        runs: [workflowRun(7, 5, 'schedule')],
        jobs: { 7: [{ ...job(7, 'suite', 'failure'), workflow_name: 'Nightly' }] },
        statuses: [{ context: 'deploy', state: 'failure', target_url: null }],
      })
      await gh.poller.pass()
      expect(gh.received.map((r) => r.alert?.subject)).toEqual(['o/r:suite', 'o/r:deploy'])
      const [suite] = gh.received
      expect(suite?.signal.title).toContain('"suite"')
      expect(suite?.signal.text).toContain('Workflow: Nightly')
      expect(suite?.alert?.workflow).toBe('o/r:main:5')
      await gh.poller.pass()
      expect([times(gh, '/check-runs'), times(gh, '/commits/main/status')]).toEqual([1, 2])
      expect(gh.logged.filter((line) => /check-runs|status 403/.test(line))).toEqual([])
    })

    test('commit statuses the token may not read are said once, and the Actions jobs still speak', async () => {
      const gh = refused({
        runs: [workflowRun(7, 5)],
        jobs: { 7: [job(7, 'ci', 'failure')] },
        statusRefused: true,
      })
      await gh.poller.pass()
      await gh.poller.pass()
      expect(gh.received.map((r) => r.alert?.subject)).toEqual(['o/r:ci', 'o/r:ci'])
      expect(times(gh, '/commits/main/status')).toBe(1)
      expect(gh.logged.filter((line) => line.includes('403'))).toEqual([
        'github intake: o/r status 403, its commit statuses are unseen until a restart',
      ])
    })

    test("a rate limit's 403 is logged and not remembered as a refusal", async () => {
      const gh = setup({
        projects: [project({ sources: ['checks'], github: null })],
        answer: (url) => {
          if (url === `${API}/repos/o/r`) return Response.json({ default_branch: 'main' })
          if (url.includes('/check-runs')) {
            return new Response('slow down', { status: 403, headers: { 'x-ratelimit-remaining': '0' } })
          }
          return undefined
        },
      })
      await gh.poller.pass()
      await gh.poller.pass()
      const stopped = "github intake: o/r check-runs 403, GitHub's rate limit: the pass stops"
      expect(gh.logged).toEqual([stopped, stopped])
      expect(gh.calls.filter((c) => c.url.includes('/check-runs'))).toHaveLength(2)
      expect(gh.calls.some((c) => c.url.includes('/actions/runs'))).toBe(false)
    })

    test("a completed run's jobs are read once, a running one's on every pass", async () => {
      const gh = refused({
        runs: [workflowRun(2, 2, 'push', 'in_progress'), workflowRun(1, 1)],
        jobs: { 1: [job(1, 'ci', 'success')], 2: [job(2, 'slow', null)] },
      })
      await gh.poller.pass()
      await gh.poller.pass()
      const reads = (id: number) => gh.calls.filter((c) => c.url.includes(`/actions/runs/${id}/jobs`)).length
      expect([reads(1), reads(2)]).toEqual([1, 2])
    })

    test('a repo with no CI files nothing and logs nothing', async () => {
      const gh = refused({ runs: [], jobs: {} })
      await gh.poller.pass()
      expect(gh.received).toEqual([])
      expect(gh.logged).toEqual([])
    })
  })

  test('a project that does not hear checks has none read', async () => {
    const { world, answer, run } = checksWorld()
    world.runs = [run('ci', 'failure')]
    const gh = setup({ answer })
    await gh.poller.pass()
    expect(gh.calls.some((c) => c.url.includes('/commits/'))).toBe(false)
    expect(gh.received.filter((r) => r.signal.source === 'checks')).toEqual([])
  })

  test('a failing request is one line without the token or the body, and the next project is still polled', async () => {
    const { world, answer, run } = checksWorld()
    world.runs = []
    const gh = setup({
      projects: [project({ sources: ['checks'], repo: 'r' }), project({ sources: ['checks'], repo: 's' })],
      remotes: { '/src/r': 'https://github.com/o/r', '/src/s': 'https://github.com/o/s' },
      answer: (url) => {
        if (url.startsWith(`${API}/repos/o/r`) && !url.includes('/issues')) return new Response('boom', { status: 500 })
        if (url === `${API}/repos/o/s`) return Response.json({ default_branch: 'trunk' })
        if (url.includes('/commits/trunk/check-runs')) {
          return Response.json({ check_runs: [{ ...run('ci', 'failure'), head_sha: SHA2 }] })
        }
        if (url.includes('/commits/trunk/status')) return Response.json({ sha: SHA2, statuses: [] })
        return answer(url)
      },
    })
    await gh.poller.pass()
    expect(gh.received.filter((r) => r.signal.source === 'checks').map((r) => r.alert?.subject)).toEqual(['o/s:ci'])
    expect(gh.logged).toEqual(['github intake: o/r repo 500'])
    const text = gh.logged.join('\n')
    expect(text).not.toContain(TOKEN)
    expect(text).not.toContain('boom')
  })
})

describe('what a red Actions job says', () => {
  const recorded = async (name: string) => Bun.file(`${import.meta.dir}/fixtures/${name}`).text()
  const PAGE = 'https://github.com/o/r/actions/runs/46253476699/job/141316747053'
  const JOB = `${API}/repos/o/r/actions/jobs/141316747053`
  const BLOB = 'https://blob.test/log?sig=signed'
  const STEP = 'Run make e2e E2E_SHARD=1/3'
  const TITLE = 'Failing check "e2e (1/3)" on o/r (main)'
  const REPRODUCE = 'gh run view 46253476699 --job 141316747053 --log-failed --repo o/r'

  /** One red check run of the recorded job; the log answers with a redirect to its blob, as GitHub does. */
  async function redJob(
    options: {
      log?: string
      logStatus?: number
      logHeaders?: Record<string, string>
      subjects?: SubjectState[]
      levels?: boolean
    } = {},
  ) {
    const { world, answer, run } = checksWorld()
    world.runs = [{ ...run('e2e (1/3)', 'failure'), html_url: PAGE }]
    const job = await recorded('red-job.json')
    const log = options.log ?? (await recorded('red-job-log.txt'))
    const gh = setup({
      projects: [WITH_CHECKS],
      ...(options.subjects ? { subjects: options.subjects } : {}),
      ...(options.levels ? { levels: true } : {}),
      answer: (url) => {
        if (url === JOB) return new Response(job)
        if (url === `${API}/repos/o/r/actions/runs/46253476699`) return Response.json({ workflow_id: 5 })
        if (url === `${JOB}/logs`) {
          return options.logStatus
            ? new Response('boom', { status: options.logStatus, headers: options.logHeaders ?? {} })
            : new Response(null, { status: 302, headers: { location: BLOB } })
        }
        if (url === BLOB) return new Response(log)
        return answer(url)
      },
    })
    const checks = () => gh.received.filter((r) => r.signal.source === 'checks')
    const facts = () => checks()[0]?.alert?.facts as { log: string }
    const jobCalls = () => gh.calls.filter((c) => c.url.includes('/actions/jobs/') || c.url === BLOB)
    return { gh, world, checks, facts, jobCalls }
  }

  test('the facts hold the failed step and the last lines of its log, and the text names the step', async () => {
    const red = await redJob()
    await red.gh.poller.pass()
    expect(red.checks()[0]?.signal.title).toBe(TITLE)
    expect(red.checks()[0]?.signal.text).toBe(`${TITLE}\nFailed steps: ${STEP}`)
    expect(red.facts()).toMatchObject({ check: 'e2e (1/3)', job: 'e2e (1/3)', steps: [STEP], reproduce: REPRODUCE })
    const { log } = red.facts()
    expect(log.split('\n').length).toBeLessThanOrEqual(60)
    expect(JSON.stringify(log).length - 2).toBeLessThanOrEqual(4000)
    expect(log).toContain('1 failed')
    expect(log.endsWith('##[error]Process completed with exit code 2.')).toBe(true)
    // no stamps, no terminal colours, nothing of the step after
    expect(log).not.toMatch(/\d{4}-\d\d-\d\dT\d\d:/)
    expect(log).not.toContain('\u001b')
    expect(log).not.toContain('upload')
    // the token goes to GitHub and never to the blob store
    expect(red.jobCalls().map((c) => [c.url, c.headers.get('Authorization')])).toEqual([
      [JOB, `Bearer ${TOKEN}`],
      [`${JOB}/logs`, `Bearer ${TOKEN}`],
      [BLOB, null],
    ])
  })

  test('a log that cannot be read still files, with the reason in its place', async () => {
    const red = await redJob({ logStatus: 404 })
    await red.gh.poller.pass()
    expect(red.facts()).toMatchObject({ steps: [STEP], log: 'not read: github 404', reproduce: REPRODUCE })
    expect(red.gh.logged).toEqual(['github intake: o/r job 141316747053 log not read: github 404'])
  })

  test('a log GitHub answers 5xx for is a warning, not an error', async () => {
    const red = await redJob({ logStatus: 503, levels: true })
    await red.gh.poller.pass()
    expect(red.gh.warned).toEqual(['github intake: o/r job 141316747053 log not read: github 503'])
    expect(red.gh.logged).toEqual([])
  })

  test("a log refused for GitHub's rate limit is a warning, not an error", async () => {
    const red = await redJob({ logStatus: 403, logHeaders: { 'x-ratelimit-remaining': '0' }, levels: true })
    await red.gh.poller.pass()
    // nothing is filed without its evidence
    expect(red.gh.received).toEqual([])
    expect(red.gh.warned).toEqual([
      "github intake: o/r job 141316747053 log not read: github rate limit, GitHub's rate limit: the pass stops",
    ])
    expect(red.gh.logged).toEqual([])
  })

  test('a secret-shaped string in the log is scrubbed', async () => {
    const secret = `ghp_${'a1'.repeat(18)}`
    const log = (await recorded('red-job-log.txt')).replace(
      /^(.*)##\[error\]/m,
      `2026-11-29T10:46:17.7900000Z using ${secret} and DB_PASSWORD=hunter22\n$1##[error]`,
    )
    const red = await redJob({ log })
    await red.gh.poller.pass()
    expect(red.facts().log).toContain('using [redacted] and DB_PASSWORD=[redacted]')
    expect(JSON.stringify(red.checks())).not.toContain(secret)
    expect(JSON.stringify(red.checks())).not.toContain('hunter22')
  })

  test('the job is read once: not again on the next pass, and not for a subject that is open', async () => {
    const red = await redJob()
    await red.gh.poller.pass()
    await red.gh.poller.pass()
    expect(red.jobCalls()).toHaveLength(3)
    expect(red.checks()).toHaveLength(2)
    expect(red.checks()[1]?.alert?.facts).toEqual(red.facts())

    const known = await redJob({ subjects: [open('o/r:e2e (1/3)')] })
    await known.gh.poller.pass()
    expect(known.jobCalls()).toEqual([])
    expect(known.checks()[0]?.signal.text).toBe(TITLE)
  })

  test("a commit status that links a job gets no job evidence, only the run's workflow", async () => {
    const { world, answer } = checksWorld()
    world.statuses = [{ context: 'ci/legacy', state: 'failure', target_url: PAGE }]
    const gh = setup({ projects: [WITH_CHECKS], answer })
    await gh.poller.pass()
    const [status] = gh.received.filter((r) => r.signal.source === 'checks')
    expect(status?.signal.text).toBe(status?.signal.title ?? '')
    expect(status?.alert?.facts).toEqual({
      check: 'ci/legacy',
      kind: 'status',
      result: 'failure',
      sha: SHA1,
      branch: 'main',
      url: PAGE,
    })
    // the world answers no run, so the run stands for itself
    expect(status?.alert?.workflow).toBe('o/r:main:run-46253476699')
    expect(gh.calls.some((c) => c.url.includes('/actions/jobs/'))).toBe(false)
  })
})

describe('the GitHub write-back', () => {
  const ID = issueId(12)
  const MARKER = `<!-- factory-issue:${ID} -->`
  const back = (extra: Partial<Writeback> = {}): Writeback => ({
    issueId: ID,
    subject: 'o/r#5',
    outcome: 'done',
    admitted: 'author',
    summary: 'Added dark mode.\nSecond line stays home.',
    ...extra,
  })

  function writeSetup(writeback: Writeback) {
    const writes: Call[] = []
    const state = { comments: [] as unknown[], status: 200, headers: {} as Record<string, string> }
    const gh = setup({
      projects: [],
      writebacks: [writeback],
      answer: (url, call) => {
        if (!url.startsWith(`${API}/repos/o/r/issues/5`)) return undefined
        if (call.method !== 'GET') writes.push(call)
        if (state.status !== 200) return new Response('secret body', { status: state.status, headers: state.headers })
        if (call.method === 'GET') {
          const page = Number(new URL(url).searchParams.get('page') ?? 1)
          return Response.json(state.comments.slice((page - 1) * 100, page * 100))
        }
        return Response.json({}, { status: call.method === 'POST' ? 201 : 200 })
      },
    })
    return { gh, writes, state }
  }

  test('a done author-admitted Issue gets one comment with the marker and a close, and the result is recorded', async () => {
    const { gh, writes } = writeSetup(back())
    await gh.poller.pass()
    expect(writes.map((w) => w.method)).toEqual(['POST', 'PATCH'])
    expect(JSON.parse(writes[0]?.body ?? '{}')).toEqual({ body: `${MARKER}\nDone by the factory. Added dark mode.` })
    expect(JSON.parse(writes[1]?.body ?? '{}')).toEqual({ state: 'closed', state_reason: 'completed' })
    expect(gh.wroteBack).toEqual([{ issueId: ID, result: 'written' }])
    expect(gh.logged).toEqual([])
  })

  test('a done Issue without a summary gets the plain sentence; a long first line is clipped to 300', async () => {
    const plain = writeSetup(back({ summary: null }))
    await plain.gh.poller.pass()
    expect(JSON.parse(plain.writes[0]?.body ?? '{}')).toEqual({ body: `${MARKER}\nDone by the factory.` })
    const long = writeSetup(back({ summary: 'x'.repeat(500) }))
    await long.gh.poller.pass()
    const sentence = (JSON.parse(long.writes[0]?.body ?? '{}') as { body: string }).body
    expect(sentence).toBe(`${MARKER}\nDone by the factory. ${'x'.repeat(300)}`)
  })

  test('a marker already on the issue posts no second comment, also on the second page of comments', async () => {
    const first = writeSetup(back())
    first.state.comments = [{ body: `earlier\n${MARKER}\nDone.` }]
    await first.gh.poller.pass()
    expect(first.writes.map((w) => w.method)).toEqual(['PATCH'])
    expect(first.gh.wroteBack).toEqual([{ issueId: ID, result: 'already' }])

    const second = writeSetup(back())
    second.state.comments = [...Array.from({ length: 100 }, () => ({ body: 'noise' })), { body: MARKER }]
    await second.gh.poller.pass()
    expect(second.writes.map((w) => w.method)).toEqual(['PATCH'])
  })

  test("a stranger's issue gets the comment but is not closed on GitHub", async () => {
    const { gh, writes } = writeSetup(back({ admitted: 'label' }))
    await gh.poller.pass()
    expect(writes.map((w) => w.method)).toEqual(['POST'])
    expect(writes[0]?.body).toContain(MARKER)
  })

  test('another outcome comments but does not close the GitHub issue', async () => {
    const { gh, writes } = writeSetup(back({ outcome: 'dropped' }))
    await gh.poller.pass()
    expect(writes.map((w) => w.method)).toEqual(['POST'])
    expect(writes[0]?.body).toContain('Closed by the factory without a change: dropped.')
  })

  test('a 403 is recorded as refused, logged in one line without the token or body, and a 500 is not recorded', async () => {
    const refused = writeSetup(back())
    refused.state.status = 403
    await refused.gh.poller.pass()
    expect(refused.gh.wroteBack).toEqual([{ issueId: ID, result: 'refused-403' }])
    expect(refused.gh.logged).toEqual(['github intake: write-back to o/r refused-403'])
    expect(refused.gh.logged.join('\n')).not.toContain(TOKEN)
    expect(refused.gh.logged.join('\n')).not.toContain('secret body')

    const failing = writeSetup(back())
    failing.state.status = 500
    await failing.gh.poller.pass()
    expect(failing.gh.wroteBack).toEqual([])
    expect(failing.gh.logged).toEqual(['github intake: write-back to o/r failed (500)'])
  })

  test("a rate limit's 403 is not recorded: the next pass posts the comment; a plain 403 is not asked again", async () => {
    const { gh, writes, state } = writeSetup(back())
    state.status = 403
    state.headers = { 'x-ratelimit-remaining': '0' }
    await gh.poller.pass()
    expect(gh.wroteBack).toEqual([])
    state.status = 200
    await gh.poller.pass()
    expect(writes.map((w) => w.method)).toEqual(['POST', 'PATCH'])
    expect(gh.wroteBack).toEqual([{ issueId: ID, result: 'written' }])
  })

  test('a subject that is not owner/name#n is skipped', async () => {
    const { gh, writes } = writeSetup(back({ subject: '../x/y#5' }))
    await gh.poller.pass()
    expect(writes).toEqual([])
    expect(gh.wroteBack).toEqual([])
  })
})

describe('the pass stop between repos', () => {
  test('a stop during one repo ends the pass before the next repo is read', async () => {
    const stop = new AbortController()
    const { poller, calls } = setup({
      projects: [project({ repo: 'a' }), project({ repo: 'b' })],
      remotes: { '/src/a': 'https://github.com/o/a.git', '/src/b': 'https://github.com/o/b.git' },
      answer: (url) => {
        if (url.includes('/repos/o/a/')) stop.abort()
        return undefined
      },
    })
    const ended = await withPassStop(stop.signal, () => poller.pass()).catch((error: unknown) => error)
    expect(ended).toBeInstanceOf(PassStopped)
    expect(calls.some((call) => call.url.includes('/repos/o/a/'))).toBe(true)
    expect(calls.some((call) => call.url.includes('/repos/o/b/'))).toBe(false)
  })
})
