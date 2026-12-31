import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import * as z from 'zod'
import {
  ArtifactDetail,
  ErrandList,
  LeadLive,
  NowModel,
  ProductModel,
  QueueOrder,
  SignalList,
  TestFailuresModel,
} from '@software-factory/contract'
import { OPERATION_EXTENSIONS } from '../src/filing.ts'
import { OPERATIONS } from '../src/generated/operations.ts'
import {
  artifactShowPlain,
  errandListPlain,
  leadLivePlain,
  nowPlain,
  productPlain,
  queueOrderNotice,
  queueOrderPlain,
  signalListPlain,
  testFailuresPlain,
} from '../src/plain-lists.ts'
import { capPlain, PLAIN_LIMIT } from '../src/output.ts'
import { run } from '../src/run.ts'

/** Reads that print a list of objects and have no plain form yet, by command. A name here must stay without a form. */
const KNOWN_WITHOUT: readonly string[] = [
  'capacity get',
  'door routes',
  'health get',
  'issue quality',
  'project list',
  'accounts status',
  'read agents',
  'artifact collection-list',
  'artifact changes',
  'away get',
  'read capacity-loop',
  'read changes',
  'read decision-results',
  'decision list',
  'decision show',
  'errand show',
  'read faults',
  'read finders',
  'read flow-map',
  'read flow-trend',
  'read friction',
  'read health',
  'read host',
  'issue spans',
  'read judgments',
  'read kpis',
  'read limit',
  'read look-at',
  'loop list',
  'read machine-use',
  'read machines',
  'mark list',
  'read overview',
  'permission list',
  'read places',
  'read plan-graph',
  'read plan-words',
  'read product-heads',
  'read project-index',
  'read project-hygiene',
  'read project-setup',
  'read retro',
  'read sessions',
  'lead changes',
  'lead story',
  'read settled',
  'read shipped',
  'thread tiers',
  'read way',
]

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/plain-lists/${name}.json`, import.meta.url), 'utf8'))

const bytes = (text: string): number => new TextEncoder().encode(text).length
const noJsonLine = (text: string): boolean => text.split('\n').every((line) => !/^[{[]/.test(line))

const artifact = (content?: string): ArtifactDetail => {
  const detail = ArtifactDetail.parse(fixture('artifact-show'))
  return content === undefined ? detail : { ...detail, content }
}

async function cli(body: unknown, argv: string[]) {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => Response.json(body) })
  let out = ''
  try {
    const code = await run(argv, {
      env: { FACTORY_URL: server.url.href, FACTORY_TOKEN: 'test-token' },
      out: (text) => {
        out += text
      },
      err: () => {},
      stdin: () => Promise.resolve(''),
      readFile: (path: string) => Bun.file(path).text(),
    })
    return { code, out }
  } finally {
    await server.stop(true)
  }
}

describe('plain forms of the list reads', () => {
  test('each verb registers its form', () => {
    expect(OPERATION_EXTENSIONS['artifact.show']?.plain).toBe(artifactShowPlain)
    expect(OPERATION_EXTENSIONS['queue.order']?.plain).toBe(queueOrderPlain)
    expect(OPERATION_EXTENSIONS['errand.list']?.plain).toBe(errandListPlain)
    expect(OPERATION_EXTENSIONS['signal.list']?.plain).toBe(signalListPlain)
    expect(OPERATION_EXTENSIONS['lead.live']?.plain).toBe(leadLivePlain)
    expect(OPERATION_EXTENSIONS['read.now']?.plain).toBe(nowPlain)
    expect(OPERATION_EXTENSIONS['read.test-failures']?.plain).toBe(testFailuresPlain)
  })

  test('artifact show: no line is JSON, and the ids are all there', () => {
    const text = artifactShowPlain(artifact())
    expect(noJsonLine(text)).toBe(true)
    for (const id of ['artifact_01a2', 'annotation_a1', 'annotation_b2']) expect(text).toContain(id)
    expect(text).toContain('with_notes')
  })

  test('artifact show: an artifact of 20,000 bytes shows both annotations within the cut', async () => {
    const content = 'A paragraph of the report about the lists, one line an entry.\n'.repeat(400)
    expect(bytes(content)).toBeGreaterThanOrEqual(20_000)
    const cut = capPlain(artifactShowPlain(artifact(content)))
    expect(bytes(cut)).toBeLessThanOrEqual(PLAIN_LIMIT + 200)
    expect(cut).toContain('annotation_a1')
    expect(cut).toContain('annotation_b2')
    expect(cut).toContain('KB in all')
  })

  test('artifact show over the CLI keeps both annotations in the cut of a 20,000-byte artifact', async () => {
    const content = 'A paragraph of the report about the lists, one line an entry.\n'.repeat(400)
    const { code, out } = await cli({ ...artifact(content) }, [
      'artifact',
      'show',
      'artifact_01a2',
      '--format',
      'plain',
    ])
    expect(code).toBe(0)
    expect(out).toContain('annotation_a1')
    expect(out).toContain('annotation_b2')
  })

  test('queue order: one line per Issue', () => {
    const model = QueueOrder.parse(fixture('queue-order'))
    const lines = queueOrderPlain(model).split('\n')
    expect(lines).toHaveLength(model.queue.length)
    model.queue.forEach((entry, i) => expect(lines[i]).toContain(entry.issue.replace('issue_', '#')))
  })

  test('queue order: a line a crowded merge line moved says so', () => {
    const [entry] = QueueOrder.parse(fixture('queue-order')).queue
    expect(queueOrderPlain({ queue: [{ ...entry, lineWaiting: 3 }], notes: [] })).toEndWith(
      'nothing holds it; later because 3 landings wait in its merge line',
    )
  })

  test('queue order: its notes go to stderr as one line', () => {
    const model = QueueOrder.parse(fixture('queue-order'))
    expect(queueOrderNotice(model)).toContain('"notice"')
    expect(queueOrderNotice({ queue: [], notes: [] })).toBe('')
  })

  test('queue order over the CLI: one line per Issue on stdout, the notes on stderr', async () => {
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => Response.json(fixture('queue-order')) })
    let out = ''
    let err = ''
    try {
      const code = await run(['queue', 'order', '--format', 'plain'], {
        env: { FACTORY_URL: server.url.href, FACTORY_TOKEN: 'test-token' },
        out: (text) => {
          out += text
        },
        err: (text) => {
          err += text
        },
        stdin: () => Promise.resolve(''),
        readFile: (path: string) => Bun.file(path).text(),
      })
      expect(code).toBe(0)
    } finally {
      await server.stop(true)
    }
    expect(out.trimEnd().split('\n')).toHaveLength(QueueOrder.parse(fixture('queue-order')).queue.length)
    expect(err).toContain('"notice"')
  })

  test('errand list: no line is JSON, and an empty answer says so in words', () => {
    const model = ErrandList.parse(fixture('errand-list'))
    const text = errandListPlain(model, {})
    expect(noJsonLine(text)).toBe(true)
    expect(text.split('\n')).toHaveLength(model.errands.length)
    expect(text).toContain('errand_0199')
    expect(errandListPlain({ errands: [] }, { open: 'yes' })).toBe('no open Errands')
    expect(errandListPlain({ errands: [] }, {})).toBe('no Errands')
  })

  test('signal list: no line is JSON, and an empty answer names its state', () => {
    const model = SignalList.parse(fixture('signal-list'))
    const text = signalListPlain(model, {})
    expect(noJsonLine(text)).toBe(true)
    expect(text).toContain('signal_01')
    expect(text).toContain('#5251')
    expect(signalListPlain({ signals: [] }, { state: 'promoted' })).toBe('no promoted signals')
  })

  test('lead live: no line is JSON, and a long run shows its newest steps and counts the rest', () => {
    const live = LeadLive.parse(fixture('lead-live'))
    const text = leadLivePlain(live)
    expect(noJsonLine(text)).toBe(true)
    expect(text).toContain('The forms are written')
    expect(text).toContain('helper_3')
    const long = {
      ...live,
      acts: Array.from({ length: 15 }, (_, i) => ({ tool: 'Read', line: `step ${i}`, agentId: null, failed: false })),
    }
    const cut = leadLivePlain(long)
    expect(cut).toContain('earlier\t3 steps not shown')
    expect(cut).toContain('step 14')
    expect(cut).not.toContain('step 2\n')
  })
})

describe('read now and read test-failures: plain forms', () => {
  test('read now: no line is JSON, the headline, the counts, then a line per product', () => {
    const model = NowModel.parse(fixture('now'))
    const text = nowPlain(model)
    const lines = text.split('\n')
    expect(noJsonLine(text)).toBe(true)
    expect(lines[0]).toBe('The host is the limit\tThree Issues wait for the machine.')
    expect(lines[1]).toContain('at work 4, proving 2, queued 13, can start 3, cannot yet 10, shipped 21')
    expect(lines).toHaveLength(2 + model.cannotYetReasons.length + model.products.length + 1)
    expect(lines[lines.length - 1]).toBe('other\t0\t0\t0\t0\t-')
  })

  test('read now: a part the newest read did not answer is named, with when it was read', () => {
    const model = NowModel.parse(fixture('now'))
    const lines = nowPlain({
      ...model,
      parts: { ...model.parts, queue: { state: 'old', readAt: '2026-12-30T08:00:00Z' } },
    }).split('\n')
    expect(lines.filter((line) => line.startsWith('part\t'))).toHaveLength(1)
    expect(lines.some((line) => line.startsWith('part\tqueue\told\t'))).toBe(true)
  })

  test('read now: a figure the server did not read is a dash, and a product with no holding reason says so', () => {
    const model = NowModel.parse(fixture('now'))
    const product = { ...model.products[1], shipped: null }
    const lines = nowPlain({ ...model, products: [product] }).split('\n')
    expect(lines).toContain('Factory\t2\t1\t8\t-\t-')
  })

  test('read test-failures: no line is JSON, the counts come first, then a line per red run', () => {
    const model = TestFailuresModel.parse(fixture('test-failures'))
    const text = testFailuresPlain(model)
    const lines = text.split('\n')
    expect(noJsonLine(text)).toBe(true)
    expect(lines[0]).toContain('software-factory')
    expect(lines.filter((line) => line.startsWith('step\t'))).toHaveLength(model.byStep.length)
    expect(lines.filter((line) => line.startsWith('test\t'))).toHaveLength(model.byTest.length)
    expect(lines.filter((line) => line.startsWith('run\t'))).toHaveLength(model.runs.length)
    expect(text).toContain('plain-lists artifact show: no line is JSON')
    expect(text).toContain('no test named')
  })

  test('read test-failures: a test red in CI is one line with its branches and Issue, also with no red run here', () => {
    const model = TestFailuresModel.parse(fixture('test-failures'))
    const lines = testFailuresPlain({ ...model, totalRuns: 0 }).split('\n')
    expect(lines).toHaveLength(3)
    expect(lines[1]).toContain('1 red runs unread')
    expect(lines[2]).toContain('4 branches: factory/4-1, factory/3-1, factory/2-1, +1 more')
    expect(lines[2]).toContain('issue_123')
  })

  test('read test-failures: an empty answer says so in words', () => {
    const model = TestFailuresModel.parse(fixture('test-failures'))
    const empty = {
      ...model,
      totalRuns: 0,
      totalTests: 0,
      byStep: [],
      byHost: [],
      byTest: [],
      runs: [],
      ci: { ...model.ci, unread: 0, tests: [] },
    }
    expect(testFailuresPlain(empty)).toBe('no red runs of software-factory in 24 h')
    expect(testFailuresPlain({ ...empty, test: 'flaky' })).toBe(
      'no red run of software-factory in 24 h with a failed test matching flaky',
    )
  })
})

describe('read product in plain', () => {
  const series = [0, 1]
  const product = ProductModel.parse({
    at: '2026-12-30T09:00:00Z',
    from: '2026-12-29T10:00:00Z',
    key: 'factory',
    name: 'Factory',
    sentence: '3 agents at work.',
    broken: false,
    counts: { atWork: 3, proving: 1, queued: null, canStart: 0, cannotYet: 0, shipped: 6, shippedWeek: 40 },
    hours: { shipped: series, atWork: series, queued: series },
    lastShippedAt: '2026-12-30T08:00:00Z',
    lastsHours: 14,
    his: 1,
    chats: { open: 9, new: 1 },
    newDocuments: 0,
    faults: 1,
    findings: 0,
    openPlans: 1,
    nextPlan: null,
    repos: ['software-factory'],
    plans: [
      {
        plan: 'software-factory/inside',
        name: 'Inside',
        built: 3,
        total: 5,
        standing: 'Two steps\nrun.',
        end: { endsAt: null, hoursLeft: null, by: 'unknown', why: 'no pace' },
        next: '',
      },
    ],
    cameOut: Array.from({ length: 6 }, (_, i) => ({
      issue: `issue_${i + 1}`,
      title: 'A title',
      short: 'A title',
      line: i === 0 ? '' : 'A chat shows its model.',
      at: '2026-12-30T08:00:00Z',
      repo: 'software-factory',
      picture: false,
      look: null,
    })),
    chatList: [
      { thread: 7, title: 'Mail', state: 'asks', sentence: 'It asks you.', new: true, since: '2026-12-30T08:00:00Z' },
    ],
    documents: [],
    faultList: [{ id: 'fault_1', what: 'Deploy is red.', since: '2026-12-30T08:00:00Z', issue: null }],
    matters: [{ id: 'errand_1', act: 'Approve the release', minutes: 2 }],
    parts: [],
  })

  test('the sentence, counts, work left, plans, five ships, chats, faults and what is his; no line is JSON', () => {
    const text = productPlain(product)
    expect(noJsonLine(text)).toBe(true)
    const lines = text.split('\n')
    expect(lines.slice(0, 2)).toEqual(['Factory\tfactory', '3 agents at work.'])
    expect(lines).toContain('work left\t14 h')
    expect(lines).toContain('plan\tsoftware-factory/inside\t3/5\tTwo steps run.')
    expect(lines.filter((line) => line.startsWith('shipped\t'))).toHaveLength(5)
    expect(text).toContain('chat\t8 more not shown')
    expect(text).toContain('fault\tnobody on it\tDeploy is red.')
    expect(text).toContain('yours\terrand_1\t2 min\tApprove the release')
  })

  test('over the CLI', async () => {
    const { code, out } = await cli(product, ['read', 'product', 'factory', '--format', 'plain'])
    expect(code).toBe(0)
    expect(out.trimEnd()).toBe(productPlain(product))
  })
})

describe('every list read has a plain form or is in KNOWN_WITHOUT', () => {
  type Schema = Record<string, unknown>
  const defsOf = (root: Schema): Record<string, Schema> => (root.$defs ?? {}) as Record<string, Schema>
  /** a schema with its `$ref` followed: the answer's root and its `items` are named in `$defs` */
  const resolve = (node: Schema, defs: Record<string, Schema>): Schema => {
    if (typeof node.$ref !== 'string') return node
    return resolve(defs[node.$ref.replace('#/$defs/', '')] ?? {}, defs)
  }
  const isType = (node: Schema, type: string): boolean =>
    Array.isArray(node.type) ? node.type.includes(type) : node.type === type
  /** an array of objects, a nullable one included */
  const listOfObjects = (node: Schema, defs: Record<string, Schema>): boolean => {
    const variants = Array.isArray(node.anyOf) ? (node.anyOf as Schema[]).map((v) => resolve(v, defs)) : [node]
    return variants.some((v) => isType(v, 'array') && isType(resolve((v.items ?? {}) as Schema, defs), 'object'))
  }
  /** an answer holding a list of objects at its top or one level below */
  const printsList = (root: Schema): boolean => {
    const defs = defsOf(root)
    const top = resolve(root, defs)
    if (listOfObjects(top, defs)) return true
    if (!isType(top, 'object')) return false
    return Object.values((top.properties ?? {}) as Record<string, Schema>).some((prop) =>
      listOfObjects(resolve(prop, defs), defs),
    )
  }

  const listReads = OPERATIONS.filter((op) => op.method === 'GET' && op.responses[200] !== undefined)
    .filter((op) =>
      printsList(
        z.toJSONSchema(op.responses[200] as z.ZodType, {
          io: 'output',
          reused: 'inline',
          unrepresentable: 'any',
        }) as Schema,
      ),
    )
    .map((op) => ({ command: op.command.join(' '), operationId: op.operationId }))
  const withoutForm = listReads
    .filter((read) => OPERATION_EXTENSIONS[read.operationId]?.plain === undefined)
    .map((read) => read.command)

  test('a list read with no form is named in KNOWN_WITHOUT', () => {
    expect(withoutForm.filter((command) => !KNOWN_WITHOUT.includes(command))).toEqual([])
  })

  test('KNOWN_WITHOUT names only list reads that have no form', () => {
    expect(KNOWN_WITHOUT.filter((command) => !withoutForm.includes(command))).toEqual([])
  })

  test('the seven verbs are list reads with a form', () => {
    const commands = listReads.map((read) => read.command)
    for (const command of [
      'artifact show',
      'queue order',
      'errand list',
      'signal list',
      'lead live',
      'read now',
      'read test-failures',
    ]) {
      expect(commands).toContain(command)
    }
  })
})
