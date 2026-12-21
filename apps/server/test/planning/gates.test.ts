import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { admissionPass } from '../../src/app/capacity-admit.ts'
import { npmRegistry } from '../../src/adapters/npm/registry.ts'
import { addEdges } from '../../src/app/planning-chain.ts'
import { answerGate, prGatePort, releaseGatePort } from '../../src/app/planning-gates.ts'
import { needsModel, readNeeds } from '../../src/read/needs.ts'
import { planningPass } from '../../src/app/planning-pass.ts'
import { syncProjects } from '../../src/app/planning-sync.ts'
import {
  GATE_CHECK_MS,
  OWN_PACKAGES,
  type PublishedVersion,
  checkDue,
  nextCheck,
  passes,
  releaseRef,
} from '../../src/domains/planning/gates.ts'
import type { GateKind } from '../../src/domains/planning/plan-tables.ts'
import type { PrLook, ReviewPort } from '../../src/domains/work/reviews.ts'
import type { IssueId } from '../../src/kernel/ids.ts'
import { PassStopped, withPassStop } from '../../src/kernel/pass-stop.ts'
import { err, ok, portError, type Result } from '../../src/kernel/result.ts'
import { account, startWorld, value, type World } from './support.ts'

const T0 = new Date('2026-12-10T12:00:00Z')

describe('what passes a gate', () => {
  const date = (ref: string) => ({ kind: 'date' as const, ref })
  test('a date holds before its time and passes at it, a date without a time never passes', () => {
    const gate = date('2026-12-10T12:00:00Z')
    expect(passes(gate, { kind: 'date', now: new Date(T0.getTime() - 1) })).toBe(false)
    expect(passes(gate, { kind: 'date', now: T0 })).toBe(true)
    expect(passes(date('2026-12-10'), { kind: 'date', now: new Date('2026-12-09T23:59:59Z') })).toBe(false)
    expect(passes(date('2026-12-10'), { kind: 'date', now: new Date('2026-12-10T00:00:00Z') })).toBe(true)
    expect(passes(date('someday'), { kind: 'date', now: T0 })).toBe(false)
  })

  test('a pull request gate passes when it is approved, merged or closed, and holds while it is open', () => {
    const gate = { kind: 'pr' as const, ref: '#91' }
    expect(passes(gate, { kind: 'pr', state: 'open', approved: false })).toBe(false)
    expect(passes(gate, { kind: 'pr', state: 'open', approved: true })).toBe(true)
    expect(passes(gate, { kind: 'pr', state: 'merged', approved: false })).toBe(true)
    expect(passes(gate, { kind: 'pr', state: 'closed', approved: false })).toBe(true)
  })

  test('a reading of another kind never passes a gate', () => {
    expect(passes({ kind: 'pr', ref: '#91' }, { kind: 'date', now: T0 })).toBe(false)
  })

  test('a date is read in every pass, any other gate once in GATE_CHECK_MS; the next check says which', () => {
    const pr = { kind: 'pr' as const, ref: '#91', checkedAt: T0 }
    expect(checkDue({ kind: 'date', checkedAt: T0 }, T0)).toBe(true)
    expect(checkDue({ kind: 'pr', checkedAt: null }, T0)).toBe(true)
    expect(checkDue(pr, new Date(T0.getTime() + GATE_CHECK_MS - 1))).toBe(false)
    expect(checkDue(pr, new Date(T0.getTime() + GATE_CHECK_MS))).toBe(true)
    expect(nextCheck(pr, T0)).toEqual(new Date(T0.getTime() + GATE_CHECK_MS))
    expect(nextCheck({ ...pr, checkedAt: null }, T0)).toEqual(T0)
    expect(nextCheck({ kind: 'date', ref: '2026-12-11', checkedAt: null }, T0)).toEqual(
      new Date('2026-12-11T00:00:00Z'),
    )
  })
})

const DAY = 86_400_000
const published = (version: string, daysAgo: number): PublishedVersion => ({
  version,
  publishedAt: new Date(T0.getTime() - daysAgo * DAY),
})
const releasePasses = (ref: string, ...versions: PublishedVersion[]) =>
  passes({ kind: 'release', ref }, { kind: 'release', versions, now: T0 })

describe('what passes a release gate', () => {
  test('a third-party version waits 7 days, a major line 14 from its first release, a pre-release is outside', () => {
    const old = published('4.0.0', 400)
    expect(releasePasses('lib@^4.1', old, published('4.1.0', 6.9))).toBe(false)
    expect(releasePasses('lib@^4.1', old, published('4.1.0', 7))).toBe(true)
    expect(releasePasses('lib@>=5', published('5.0.0', 13))).toBe(false)
    expect(releasePasses('lib@>=5', published('5.0.0', 14))).toBe(true)
    expect(releasePasses('lib@>=5.0.1', published('5.0.0', 9), published('5.0.1', 8))).toBe(false)
    expect(releasePasses('lib@>=5', published('5.0.0-rc.1', 40))).toBe(false)
  })

  test("the owner's own packages skip the cooldown, and they are the ones bunfig.toml lets skip it", async () => {
    expect(releasePasses('basalt-server@^1', published('1.0.0', 0))).toBe(true)
    // issue_8226 waited on this gate past 1.2.0 and 1.3.0, which were 2 and 1 days old
    const old = published('1.1.0', 3)
    expect(releasePasses('basalt-ui-obsidian@>1.1.0', old, published('1.2.0', 2))).toBe(true)
    expect(releasePasses('basalt-ui-obsidian@>1.1.0', old)).toBe(false)
    expect(releasePasses('basalt-ui-draw@>1.1.0', old, published('1.2.0', 2))).toBe(true)
    expect(releasePasses('lib@>1.1.0', old, published('1.2.0', 2))).toBe(false)
    const bunfig = await Bun.file(new URL('../../../../bunfig.toml', import.meta.url)).text()
    const config = Bun.TOML.parse(bunfig) as { install: { minimumReleaseAgeExcludes: string[] } }
    expect([...OWN_PACKAGES]).toEqual(config.install.minimumReleaseAgeExcludes)
  })

  test('a reference is a package and a range; a range semver cannot read never passes', () => {
    expect(releaseRef('@scope/pkg@^1.2 || >= 3.0.0')).toEqual({ name: '@scope/pkg', range: '^1.2 || >= 3.0.0' })
    expect(releaseRef('pkg@1.0.0 - 2.x')).toEqual({ name: 'pkg', range: '1.0.0 - 2.x' })
    for (const ref of ['tag v1', 'pkg', '@scope/pkg', 'pkg@', 'pkg@latest', 'pkg@>= banana', '../x@1'])
      expect(releaseRef(ref)).toBeNull()
    expect(releasePasses('basalt-ui@latest', published('3.0.0', 1))).toBe(false)
  })
})

describe('the npm registry port', () => {
  const answering = (response: () => Promise<Response>) =>
    npmRegistry({ fetch: (() => response()) as unknown as typeof fetch, timeoutMs: 20 })

  test('reads the listed versions with their publish times; an unpublished one is not listed', async () => {
    const time = { '1.0.0': '2026-12-01T00:00:00Z', '1.0.1': '2026-12-02T00:00:00Z' }
    const registry = answering(async () => Response.json({ versions: { '1.0.0': {} }, time }))
    expect(value(await registry.versions('lib'))).toEqual([
      { version: '1.0.0', publishedAt: new Date('2026-12-01T00:00:00Z') },
    ])
  })

  test('a missing package, a bad document and a timeout are errors', async () => {
    const missing = await answering(async () => new Response('no', { status: 404 })).versions('lib')
    expect(missing).toMatchObject({ ok: false, error: { kind: 'gone' } })
    const bad = await answering(async () => Response.json({})).versions('lib')
    expect(bad).toMatchObject({ ok: false, error: { kind: 'unreadable' } })
    const hung = npmRegistry({
      fetch: ((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) =>
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
        )) as unknown as typeof fetch,
      timeoutMs: 20,
    })
    expect(await hung.versions('lib')).toMatchObject({ ok: false, error: { kind: 'timeout' } })
  })

  test("the pass's stop ends a read that hangs", async () => {
    const stop = new AbortController()
    const registry = npmRegistry({
      fetch: ((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) =>
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason)),
        )) as unknown as typeof fetch,
    })
    const read = withPassStop(stop.signal, () => registry.versions('lib'))
    stop.abort()
    await expect(read).rejects.toBeInstanceOf(PassStopped)
  })
})

/** The gates step through the real planning pass, admission and Postgres, with a pull request reader the test controls. */
let world: World
beforeAll(async () => {
  world = await startWorld()
})
afterAll(async () => {
  await world.stop()
})

class FakeReviews implements ReviewPort {
  answer: Result<PrLook> = ok({ state: 'open', decision: 'none', others: 0 })
  looks: string[] = []
  async look(input: { cwd: string | null; ref: string; work: boolean }) {
    this.looks.push(input.ref)
    return this.answer
  }
}
let reviews: FakeReviews

beforeEach(async () => {
  await world.reset()
  world.source.add('solo', {
    project: { state: 'text', sha: 'sha-solo', value: { apiVersion: 'factory/v2', name: 'solo', leads: 3, lanes: {} } },
  })
  value(await syncProjects(world.deps, { fetch: false }))
  world.accounts.rows = [account('a'), account('b')]
  world.clock.set(T0)
  await world.calm()
  reviews = new FakeReviews()
  world.deps.gates = { pr: prGatePort(reviews) }
})

const later = (ms: number) => {
  world.clock.set(new Date(world.clock.now().getTime() + ms))
  return world.calm()
}

async function gated(kind: GateKind, ref: string): Promise<IssueId> {
  const issue = await world.queued({ repo: 'solo' })
  const saved = await world.deps.uow.run(async ({ planning }) =>
    ok(await planning.saveGate({ issue, kind, ref, defaultAnswer: null, due: null, source: 'test', createdAt: T0 })),
  )
  expect(value(saved)).toBe(true)
  return issue
}

const addAfter = (issue: IssueId, after: IssueId) =>
  world.deps.uow.run(async (stores) => addEdges(stores, world.deps, issue, [after], { actor: 'owner' }))

const gatesOf = async (issue: IssueId) =>
  value(await world.deps.uow.run(async ({ planning }) => ok(await planning.gates(issue))))

describe('the gates step of the planning pass', () => {
  test('a date gate holds its Issue out, names itself in the queue, and lets it in at its time', async () => {
    const at = new Date(T0.getTime() + 24 * 3_600_000)
    const issue = await gated('date', at.toISOString())

    value(await planningPass(world.deps))
    const early = value(await admissionPass(world.deps))
    expect(early.admitted).toEqual([])
    expect(early.queue[0]).toMatchObject({ issue, reason: { kind: 'gate', opensAt: at } })
    expect(early.queue[0]?.reason?.message).toContain('date gate')
    expect(early.queue[0]?.reason?.message).toContain('next check 2026-12-11 12:00 UTC')
    expect((await gatesOf(issue))[0]).toMatchObject({ checkedAt: null, passedAt: null })

    world.clock.set(at)
    await world.calm()
    expect(value(await planningPass(world.deps)).gatesPassed).toEqual([{ issue, kind: 'date', ref: at.toISOString() }])
    expect((await gatesOf(issue))[0]?.passedAt).toEqual(at)
    expect(value(await admissionPass(world.deps)).admitted.map((a) => a.issue)).toEqual([issue])
  })

  test('a pull request gate holds while the reader says open, once in GATE_CHECK_MS, and passes when it says merged', async () => {
    const issue = await gated('pr', '#91')

    expect(value(await planningPass(world.deps)).gatesPassed).toEqual([])
    const held = value(await admissionPass(world.deps))
    expect(held.admitted).toEqual([])
    expect(held.queue[0]?.reason).toMatchObject({
      kind: 'gate',
      opensAt: new Date(T0.getTime() + GATE_CHECK_MS),
    })
    expect(held.queue[0]?.reason?.message).toContain('pr gate #91')
    expect(held.queue[0]?.reason?.message).toContain('next check 2026-12-10 12:15 UTC')
    expect((await gatesOf(issue))[0]).toMatchObject({ checkedAt: T0, passedAt: null })

    await later(60_000)
    value(await planningPass(world.deps))
    expect(reviews.looks).toEqual(['#91'])

    reviews.answer = ok({ state: 'merged', decision: 'none', others: 0 })
    await later(GATE_CHECK_MS)
    expect(value(await planningPass(world.deps)).gatesPassed).toEqual([{ issue, kind: 'pr', ref: '#91' }])
    expect(reviews.looks).toEqual(['#91', '#91'])
    expect(value(await admissionPass(world.deps)).admitted.map((a) => a.issue)).toEqual([issue])
  })

  test('a reader that fails is an error of the pass and leaves the gate closed', async () => {
    const issue = await gated('pr', '#91')
    reviews.answer = err(portError('unreadable', 'gh exited 1 for 91'))

    const pass = value(await planningPass(world.deps))
    expect(pass.gatesPassed).toEqual([])
    expect(pass.errors).toEqual([`gate ${issue} pr #91: gh exited 1 for 91`])
    expect((await gatesOf(issue))[0]).toMatchObject({ checkedAt: T0, passedAt: null })
    expect(value(await admissionPass(world.deps)).admitted).toEqual([])
  })

  test('a replayed pass passes a gate once', async () => {
    const issue = await gated('pr', '#91')
    reviews.answer = ok({ state: 'open', decision: 'approved', others: 0 })

    expect(value(await planningPass(world.deps)).gatesPassed).toHaveLength(1)
    await later(GATE_CHECK_MS)
    expect(value(await planningPass(world.deps)).gatesPassed).toEqual([])
    expect(reviews.looks).toEqual(['#91'])
    expect((await gatesOf(issue))[0]).toMatchObject({ checkedAt: T0, passedAt: T0 })
  })

  const registry = (answers: Record<string, Result<PublishedVersion[]>>) => {
    const reads: string[] = []
    world.deps.gates = {
      release: releaseGatePort(
        {
          async versions(name) {
            reads.push(name)
            return answers[name] ?? err(portError('gone', `no package ${name}`))
          },
        },
        world.clock,
      ),
    }
    return reads
  }
  const hourAgo = (version: string) => published(version, 1 / 24)

  test("a release gate on the owner's package passes at once, a third-party one after its cooldown", async () => {
    registry({ 'basalt-ui': ok([hourAgo('3.0.0')]), lib: ok([published('1.0.0', 400), hourAgo('1.1.0')]) })
    const own = await gated('release', 'basalt-ui@>=3.0.0')
    const third = await gated('release', 'lib@>=1.1.0')

    expect(value(await planningPass(world.deps)).gatesPassed).toEqual([
      { issue: own, kind: 'release', ref: 'basalt-ui@>=3.0.0' },
    ])
    expect((await gatesOf(third))[0]).toMatchObject({ checkedAt: T0, passedAt: null })

    await later(7 * DAY)
    expect(value(await planningPass(world.deps)).gatesPassed).toEqual([
      { issue: third, kind: 'release', ref: 'lib@>=1.1.0' },
    ])
  })

  test('a release gate whose range no version matches holds', async () => {
    registry({ 'basalt-ui': ok([published('3.0.0', 30)]) })
    const issue = await gated('release', 'basalt-ui@>=4')
    expect(value(await planningPass(world.deps))).toMatchObject({ gatesPassed: [], errors: [] })
    expect(value(await admissionPass(world.deps)).admitted).toEqual([])
    expect((await gatesOf(issue))[0]).toMatchObject({ checkedAt: T0, passedAt: null })
  })

  test('a registry timeout leaves the gate closed and the pass reports why', async () => {
    registry({ lib: err(portError('timeout', 'the npm registry did not answer for lib in 10 s')) })
    const issue = await gated('release', 'lib@^1')
    const pass = value(await planningPass(world.deps))
    expect(pass.gatesPassed).toEqual([])
    expect(pass.errors).toEqual([`gate ${issue} release lib@^1: the npm registry did not answer for lib in 10 s`])
    expect((await gatesOf(issue))[0]).toMatchObject({ checkedAt: T0, passedAt: null })
  })

  test('two gates on one package cause one read in a pass, and the next pass reads again', async () => {
    const reads = registry({ lib: ok([published('1.0.0', 30)]) })
    await gated('release', 'lib@^2')
    await gated('release', 'lib@^3')
    value(await planningPass(world.deps))
    expect(reads).toEqual(['lib'])
    await later(GATE_CHECK_MS)
    value(await planningPass(world.deps))
    expect(reads).toEqual(['lib', 'lib'])
  })

  test('a kind with no port is never checked, and a gate of a closed Issue is not looked at', async () => {
    const release = await gated('release', 'tag v1')
    const pass = value(await planningPass(world.deps))
    expect(pass).toMatchObject({ gatesPassed: [], errors: [] })
    expect((await gatesOf(release))[0]).toMatchObject({ checkedAt: null, passedAt: null })

    const issue = await gated('pr', '#92')
    await world.db.sql`UPDATE factory.issues SET state = 'closed', outcome = 'dropped' WHERE id = ${issue}`
    value(await planningPass(world.deps))
    expect(reviews.looks).toEqual([])
  })
})

describe('an owner gate', () => {
  const due = new Date(T0.getTime() + 3_600_000)

  async function asked(question: string, fallback: string | null, by: Date | null = due): Promise<IssueId> {
    const issue = await world.queued({ repo: 'solo' })
    const saved = await world.deps.uow.run(async ({ planning }) =>
      ok(
        await planning.saveGate({
          issue,
          kind: 'owner',
          ref: question,
          defaultAnswer: fallback,
          due: by,
          source: 'test',
          createdAt: world.clock.now(),
        }),
      ),
    )
    expect(value(saved)).toBe(true)
    return issue
  }
  const notesOf = async (issue: IssueId) =>
    (await world.db.sql`
      SELECT actor, payload->>'text' AS text FROM factory.issue_events
      WHERE issue_id = ${issue} AND kind = 'noted' AND result = 'applied' ORDER BY version`) as {
      actor: string
      text: string
    }[]
  const needs = async () => needsModel(await readNeeds(world.db.sql, world.clock.now()), { redact: false })
  const gateIdOf = async (issue: IssueId) => (await gatesOf(issue))[0]?.id as number

  test('with a default holds until its date, then passes once, stamps defaulted_at and releases the Issue', async () => {
    const issue = await asked('Which arena?', 'the first')
    value(await planningPass(world.deps))
    const held = value(await admissionPass(world.deps))
    expect(held.admitted).toEqual([])
    expect(held.queue[0]?.reason).toMatchObject({ kind: 'gate', gate: 'owner', opensAt: due })
    expect(held.queue[0]?.reason?.message).not.toContain('arena')

    await later(3_600_000)
    expect(value(await planningPass(world.deps)).gatesPassed).toEqual([{ issue, kind: 'owner', ref: 'Which arena?' }])
    expect(value(await planningPass(world.deps)).gatesPassed).toEqual([])
    expect((await gatesOf(issue))[0]).toMatchObject({
      passedAt: due,
      defaultedAt: due,
      answeredBy: 'factory',
      outcome: 'the first',
    })
    expect(await notesOf(issue)).toEqual([{ actor: 'factory', text: expect.stringContaining('Answer: the first') }])
    expect(value(await admissionPass(world.deps)).admitted.map((a) => a.issue)).toEqual([issue])
    const after = await needs()
    expect(after.items).toEqual([])
    expect(after.defaulted).toMatchObject([{ issue, question: 'Which arena?', answer: 'the first' }])
  })

  test('without a default never passes by itself, and Needs you lists the oldest first with what each holds', async () => {
    const older = await asked('Ship it?', null)
    await later(60_000)
    const newer = await asked('Which colour?', null, null)
    const behind = await world.queued({ repo: 'solo' })
    value(await addAfter(behind, newer))

    await later(30 * 24 * 3_600_000)
    expect(value(await planningPass(world.deps)).gatesPassed).toEqual([])
    const queue = value(await admissionPass(world.deps)).queue
    expect(queue.find((entry) => entry.issue === older)?.reason).toMatchObject({ gate: 'owner', opensAt: null })
    const model = await needs()
    expect(model.counts).toMatchObject({ gate: 2, yours: 2 })
    expect(model.items.map((item) => item.issue)).toEqual([older, newer])
    expect(model.items[1]).toMatchObject({
      kind: 'gate',
      defaultAt: null,
      gate: { question: 'Which colour?', default: null },
      holds: { issues: [behind], rows: 0 },
    })
  })

  test('a row that restates its question keeps his answer, and the lead reads what the answer does', async () => {
    const issue = await asked('Which arena?', null, null)
    const answers = [{ answer: 'the second', does: 'the second arena is built' }]
    const restated = await world.deps.uow.run(async ({ planning }) =>
      ok(
        await planning.saveGate({
          issue,
          kind: 'owner',
          ref: 'Which arena?',
          defaultAnswer: 'the second',
          answers,
          due,
          source: 'test',
          createdAt: world.clock.now(),
        }),
      ),
    )
    expect(value(restated)).toBe(true)
    value(await answerGate(world.deps, { gate: await gateIdOf(issue), answer: 'the second', actor: 'owner' }))
    expect((await notesOf(issue))[0]?.text).toContain('It does: the second arena is built')
    await world.deps.uow.run(async ({ planning }) =>
      ok(
        await planning.saveGate({
          issue,
          kind: 'owner',
          ref: 'Which arena?',
          defaultAnswer: 'the first',
          due,
          source: 'test',
          createdAt: world.clock.now(),
        }),
      ),
    )
    expect(await gatesOf(issue)).toHaveLength(1)
    expect((await gatesOf(issue))[0]).toMatchObject({ outcome: 'the second', defaultAnswer: 'the first' })
  })

  test('his answer passes it and is noted; his delegate’s answer and a default can be overruled, his own cannot', async () => {
    const issue = await asked('Which arena?', 'the first')
    const gate = await gateIdOf(issue)
    const answer = (words: string, actor: 'owner' | 'orchestrator') =>
      answerGate(world.deps, { gate, answer: words, actor })

    expect(value(await answer('the second', 'orchestrator'))).toMatchObject({ result: 'answered', replaced: null })
    expect(value(await answer('the second', 'orchestrator'))).toMatchObject({ result: 'replayed' })
    expect((await gatesOf(issue))[0]).toMatchObject({ passedAt: T0, answeredBy: 'orchestrator', defaultedAt: null })
    expect(value(await answer('the third', 'owner'))).toMatchObject({ result: 'answered', replaced: 'the second' })
    const late = await answer('the fourth', 'orchestrator')
    expect(late.ok ? null : late.error.kind).toBe('refused')
    expect((await notesOf(issue)).map((n) => n.actor)).toEqual(['orchestrator', 'owner'])

    await later(3_600_000)
    expect(value(await planningPass(world.deps)).gatesPassed).toEqual([])
    expect((await gatesOf(issue))[0]?.outcome).toBe('the third')

    const unknown = await answerGate(world.deps, { gate: 9_999, answer: 'x', actor: 'owner' })
    expect(unknown.ok ? null : unknown.error.kind).toBe('unknown_gate')
  })
})
