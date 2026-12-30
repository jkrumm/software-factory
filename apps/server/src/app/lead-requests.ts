/**
 * A lead on another machine cannot land, verify or deploy, and its container has no docker: the mini runs those for it,
 * and the check steps that need one. One request per attempt and kind runs at a time, in a terminal of its own, and a
 * repeat attaches to it. A land, a verify and a deploy refuse each other; a step has a twin of its own and waits for none.
 * After a land ended, however it ended, the branches are written back to the host before the lead is told; after a step,
 * the files its `returns` name.
 */
import type { LeadRequestAnswer, LeadRequestBody, LeadRequestKind, LeadRequestLog } from '@software-factory/contract'
import {
  landFlagRefusal,
  landProjectsOf,
  LEAD_REQUEST_KINDS,
  STEP_REQUEST_FLAGS,
  VERIFY_TARGET,
} from '@software-factory/contract'
import type {
  LeadAttempt,
  LeadCheckout,
  LeadCheckouts,
  LeadRequestFiles,
  LeadRequestRecord,
  LeadSteps,
  RequestTerminals,
} from '../domains/leads/ports.ts'
import { issueNumber, type IssueId } from '../kernel/ids.ts'
import { err, ok, type PortError, type Result } from '../kernel/result.ts'
import { serialized } from '../kernel/serialized.ts'

export interface LeadRequestError {
  kind: 'refused' | 'unknown' | 'unavailable'
  detail: string
}

/** The lead of a socket: what of it a request is built from. */
export interface RequestingLead {
  issue: IssueId
  attempt: number
  repo: string
}

export interface LeadRequests {
  start(lead: RequestingLead, body: LeadRequestBody): Promise<Result<LeadRequestAnswer, LeadRequestError>>
  log(
    lead: RequestingLead,
    kind: LeadRequestKind,
    id: string,
    offset: number,
  ): Promise<Result<LeadRequestLog, LeadRequestError>>
  /**
   * Whether a request of the attempt has not ended. `branch`: a land or a deploy, which keeps the branch and its twin
   * where they are; `any`: a step too, which keeps the checkout from being removed.
   */
  runs(issue: number, attempt: number, what?: 'branch' | 'any'): Promise<boolean>
  /** settles the ended requests nobody reads; the sentences say what could not be done */
  settleAll(): Promise<string[]>
}

export interface LeadRequestDeps {
  checkouts: Pick<LeadCheckouts, 'twin' | 'giveBack'>
  terminals: RequestTerminals
  /** unset: a step request is refused */
  steps?: LeadSteps
  files: LeadRequestFiles
  attempt(issue: IssueId, attempt: number): Promise<Result<LeadAttempt | null>>
  /** unset: nothing can run, since the terminal gets this token only */
  agentToken: string | undefined
  apiUrl: string | undefined
  /** the `factory` the terminal runs, and the `PATH` it and what it starts find their programs on */
  factoryBin: string
  path: string
  now: () => Date
  /** the pause after the first failed write-back; each next one doubles it */
  retryMs?: number
}

/** A chunk of output per read; base64 makes it a third larger. */
const CHUNK = 256 * 1024
/** How often the branches are tried to be written back before the lead is told they were not: about ten minutes. */
const GIVE_BACK_TRIES = 8
const GIVE_BACK_PAUSE_MS = 5_000
/** The command's output and exit code, whatever it does: `$1` and `$2` name the two files, the rest is the command. */
const WRAPPER = 'log=$1 end=$2; shift 2; "$@" >"$log" 2>&1; echo "$?" >"$end.tmp" && mv "$end.tmp" "$end"'
/** What keeps the branch of an attempt where it is, and refuses the other of the two. */
const BRANCH_KINDS = LEAD_REQUEST_KINDS.filter((kind) => kind !== 'step')

/** A hang guard on `make verify`, seconds: the alarm lives through the exec. */
const VERIFY_LIMIT = ['/usr/bin/perl', '-e', 'alarm shift; exec @ARGV', '3600']

const keyOf = (issue: number, attempt: number, kind: LeadRequestKind) => `${issue}-${attempt}-${kind}`
/** Whose turn a key is: a step has its own, so it starts while a land stands in an install. */
const turnOf = (issue: number, attempt: number, kind: LeadRequestKind) =>
  kind === 'step' ? keyOf(issue, attempt, kind) : `${issue}-${attempt}`
const refused = (detail: string) => err<LeadRequestError>({ kind: 'refused', detail })
const unavailable = (error: PortError) => err<LeadRequestError>({ kind: 'unavailable', detail: error.detail })

export function leadRequests(deps: LeadRequestDeps): LeadRequests {
  /** One call at a time per attempt: two starts must not both see nothing running. */
  const inTurn = serialized()
  let settling: Promise<string[]> | undefined

  async function save(key: string, record: LeadRequestRecord): Promise<Result<LeadRequestRecord>> {
    const written = await deps.files.write(key, record)
    return written.ok ? ok(record) : written
  }

  /** What an ended command still owes the lead's host; null: nothing. */
  function writeBack(record: LeadRequestRecord): (() => Promise<Result<{ ref: string; sha: string }>>) | null {
    if (record.kind === 'land') return () => deps.checkouts.giveBack(record.checkout)
    const returns = record.step?.returns ?? []
    const { steps } = deps
    return returns.length && steps ? () => steps.stepReturns(record.checkout, returns) : null
  }

  /** The record brought up to date: an ended command is settled, what it gives back written first. */
  async function settle(key: string, record: LeadRequestRecord): Promise<Result<LeadRequestRecord>> {
    if (record.settled) return ok(record)
    let exit = await deps.files.exit(key)
    if (!exit.ok) return exit
    if (exit.value === null) {
      const live = await deps.terminals.live(key)
      // a terminal that cannot be asked about may still run
      if (!live.ok || live.value) return ok(record)
      // it may have ended between the two looks
      exit = await deps.files.exit(key)
      if (!exit.ok) return exit
      if (exit.value === null) {
        const gone = await deps.files.giveUp(
          key,
          'factory: the terminal of the request ended without an exit code\n',
          1,
        )
        if (!gone.ok) return gone
      }
    }
    const give = writeBack(record)
    if (!give) return save(key, { ...record, settled: true })
    // by time and not by call: a waiting lead asks every second
    if (record.retryAt !== null && deps.now().getTime() < Date.parse(record.retryAt)) return ok(record)
    const back = await give()
    if (back.ok) return save(key, { ...record, settled: true, written: back.value })
    const tries = record.tries + 1
    const pause = (deps.retryMs ?? GIVE_BACK_PAUSE_MS) * 2 ** record.tries
    const retryAt = new Date(deps.now().getTime() + pause).toISOString()
    if (tries < GIVE_BACK_TRIES) return save(key, { ...record, tries, retryAt })
    const what = record.kind === 'land' ? 'the branch' : "the step's files"
    const notice = `the mini could not write ${what} back to the host: ${back.error.detail}`
    return save(key, { ...record, tries, settled: true, notice })
  }

  /** The stored request of the key, settled where its command ended; null: there is none. */
  async function current(key: string): Promise<Result<LeadRequestRecord | null>> {
    const stored = await deps.files.read(key)
    if (!stored.ok || !stored.value) return stored
    return settle(key, stored.value)
  }

  const answer = (record: LeadRequestRecord, attached: boolean): LeadRequestAnswer => ({
    id: record.id,
    kind: record.kind,
    attached,
    flags: record.flags,
    head: record.head,
    ...(record.step ? { returns: record.step.returns } : {}),
  })

  /** Why this body is no request of its kind; null: it is one. */
  function refusalOf(body: LeadRequestBody): string | null {
    if (body.kind === 'land') return body.step ? 'a land takes no step' : landFlagRefusal(body.flags)
    if (body.kind === 'deploy') return body.flags.length || body.step ? 'a deploy takes no flag and no step' : null
    if (body.kind === 'verify') {
      if (body.step) return 'a verify takes no step'
      if (!body.head) return 'a verify names the commit it is about'
      return body.flags.length && body.flags.every((target) => VERIFY_TARGET.test(target))
        ? null
        : `a verify takes verify and verify-* targets, not: ${body.flags.join(' ') || 'none'}`
    }
    if (!body.step) return 'a step request names its step'
    if (body.flags.every((flag) => (STEP_REQUEST_FLAGS as readonly string[]).includes(flag))) return null
    return `a step request takes only ${STEP_REQUEST_FLAGS.join(', ')}`
  }

  interface Command {
    argv: string[]
    cwd: string
    head: string | null
    step: LeadRequestRecord['step']
  }

  /**
   * The step as the default branch's `project.yaml` declares it, run by `factory slot run` in the step twin, so it is
   * placed as any step is. Nothing runs for a name or a variable that file does not have.
   */
  async function stepCommand(
    repo: string,
    checkout: LeadCheckout,
    body: LeadRequestBody & { step: NonNullable<LeadRequestBody['step']> },
  ): Promise<Result<Command, LeadRequestError>> {
    if (!deps.steps) return refused('this server runs no steps for a lead host')
    const { name, vars, sha, tree } = body.step
    const declared = await deps.steps.declared(checkout.repo)
    if (!declared.ok) return unavailable(declared.error)
    const step = Object.hasOwn(declared.value, name) ? declared.value[name] : undefined
    if (!step) return refused(`project.yaml of ${repo}'s default branch declares no step "${name}"`)
    const unnamed = Object.keys(vars).filter((variable) => !step.vars?.includes(variable))
    if (unnamed.length) return refused(`project.yaml steps.${name}.vars does not name ${unnamed.join(', ')}`)
    const returns = [...(step.returns ?? [])]
    const twin = await deps.steps.stepTwin(checkout, sha)
    if (!twin.ok) return unavailable(twin.error)
    const assigned = Object.entries(vars).map(([variable, value]) => `${variable}=${value}`)
    const call = ['slot', 'run', ...body.flags, '--name', `${repo} ${name}`, '--', 'make', step.make ?? name]
    return ok({
      argv: [deps.factoryBin, ...call, ...assigned],
      cwd: twin.value.path,
      head: null,
      step: { name, vars, tree, returns },
    })
  }

  async function commandOf(
    repo: string,
    checkout: LeadCheckout,
    body: LeadRequestBody,
  ): Promise<Result<Command, LeadRequestError>> {
    if (body.step) return stepCommand(repo, checkout, { ...body, step: body.step })
    if (body.kind === 'deploy') {
      const argv = [
        deps.factoryBin,
        'deploy-lock',
        '--project',
        repo,
        '--',
        'make',
        '-B',
        '-C',
        checkout.repo,
        'deploy',
      ]
      return ok({ argv, cwd: checkout.repo, head: null, step: null })
    }
    // fetches what the lead pushed, so the twin holds it
    const twin = await deps.checkouts.twin(checkout)
    if (!twin.ok) return unavailable(twin.error)
    // the push carries the attempt's branch alone, so a checkout elsewhere would read another commit's result
    if (body.kind === 'verify' && twin.value.head !== body.head)
      return refused(
        `the mini holds ${twin.value.head} of the attempt's branch, not ${body.head}: commit on that branch and run it again`,
      )
    const argv =
      body.kind === 'verify'
        ? [...VERIFY_LIMIT, 'make', '-C', twin.value.path, ...body.flags]
        : [deps.factoryBin, 'land', ...body.flags]
    return ok({ argv, cwd: twin.value.path, head: twin.value.head, step: null })
  }

  /** Whether what runs is what was asked for again: a land or a deploy by its kind, a verify by its targets and commit, a step by what it sees. */
  function sameRun(running: LeadRequestRecord, body: LeadRequestBody): boolean {
    if (body.kind === 'verify') return running.head === body.head && running.flags.join(' ') === body.flags.join(' ')
    if (!body.step || !running.step) return true
    const asked = [body.step.name, body.step.tree, Object.entries(body.step.vars).sort(), body.flags]
    const runs = [running.step.name, running.step.tree, Object.entries(running.step.vars).sort(), running.flags]
    return JSON.stringify(asked) === JSON.stringify(runs)
  }

  async function start(
    lead: RequestingLead,
    body: LeadRequestBody,
  ): Promise<Result<LeadRequestAnswer, LeadRequestError>> {
    if (body.project !== undefined && body.project !== lead.repo)
      return refused(`it deploys its own project ${lead.repo}, not ${body.project}`)
    const wrong = refusalOf(body)
    if (wrong) return refused(wrong)
    // a land takes its own project by name, as the deploy does: the mini's record and checks read the repo it names
    const foreign = body.kind === 'land' ? landProjectsOf(body.flags).find((p) => p !== lead.repo) : undefined
    if (foreign !== undefined) return refused(`it lands its own project ${lead.repo}, not ${foreign}`)
    if (!deps.agentToken) return refused('the server has no agent token to give the terminal')
    const row = await deps.attempt(lead.issue, lead.attempt)
    if (!row.ok) return unavailable(row.error)
    if (!row.value?.host || !row.value.repoPath)
      return refused(`attempt ${lead.attempt} of ${lead.issue} runs on no lead host`)
    const checkout: LeadCheckout = {
      host: row.value.host,
      repo: row.value.repoPath,
      issue: issueNumber(lead.issue),
      attempt: lead.attempt,
      branch: row.value.branch,
    }

    const other = body.kind === 'step' ? [] : BRANCH_KINDS.filter((kind) => kind !== body.kind)
    const key = keyOf(checkout.issue, checkout.attempt, body.kind)
    const last = await current(key)
    if (!last.ok) return unavailable(last.error)
    if (last.value && !last.value.settled) {
      if (sameRun(last.value, body)) return ok(answer(last.value, true))
      // its exit code would answer for what it never ran
      const runs = last.value.step
        ? `the step ${last.value.step.name}`
        : `a verify of ${last.value.flags.join(' ')} at ${last.value.head}`
      return refused(`${runs} of this attempt runs: ask again when it ended`)
    }
    for (const kind of other) {
      const running = await current(keyOf(checkout.issue, checkout.attempt, kind))
      if (!running.ok) return unavailable(running.error)
      if (running.value && !running.value.settled)
        return refused(`a ${kind} of this attempt runs: ask again when it ended`)
    }

    const command = await commandOf(lead.repo, checkout, body)
    if (!command.ok) return command
    const { argv, cwd, head, step } = command.value

    const record: LeadRequestRecord = {
      id: `${key}-${deps.now().getTime().toString(36)}`,
      kind: body.kind,
      flags: body.flags,
      head,
      step,
      checkout,
      startedAt: deps.now().toISOString(),
      settled: false,
      notice: null,
      written: null,
      tries: 0,
      retryAt: null,
    }
    const cleared = await deps.files.clear(key)
    if (!cleared.ok) return unavailable(cleared.error)
    const stored = await deps.files.write(key, record)
    if (!stored.ok) return unavailable(stored.error)
    const { log, exit } = deps.files.paths(key)
    const ran = await deps.terminals.run({
      key,
      argv: ['/bin/sh', '-c', WRAPPER, 'factory-request', log, exit, ...argv],
      cwd,
      env: {
        FACTORY_TOKEN: deps.agentToken,
        ...(deps.apiUrl ? { FACTORY_URL: deps.apiUrl } : {}),
        // no lead's session and no socket: nothing hands the request over, and no hook reports it
        FACTORY_SESSION: '',
        FACTORY_API_SOCKET: '',
        PATH: deps.path,
      },
    })
    if (ran.ok) return ok(answer(record, false))
    // a call that was not answered may have started it
    const live = await deps.terminals.live(key)
    if (live.ok && live.value) return ok(answer(record, false))
    if (live.ok && ran.error.kind === 'refused') {
      const dropped = await deps.files.write(key, { ...record, settled: true, notice: ran.error.detail })
      if (!dropped.ok) return unavailable(dropped.error)
    }
    return unavailable(ran.error)
  }

  async function log(
    lead: RequestingLead,
    kind: LeadRequestKind,
    id: string,
    offset: number,
  ): Promise<Result<LeadRequestLog, LeadRequestError>> {
    const key = keyOf(issueNumber(lead.issue), lead.attempt, kind)
    const found = await current(key)
    if (!found.ok) return unavailable(found.error)
    const record = found.value
    if (!record || record.id !== id) return err({ kind: 'unknown', detail: `no ${kind} request ${id}` })
    const exit = record.settled ? await deps.files.exit(key) : ok(null)
    if (!exit.ok) return unavailable(exit.error)
    const read = await deps.files.output(key, offset, CHUNK)
    if (!read.ok) return unavailable(read.error)
    const next = offset + read.value.data.length
    return ok({
      data: Buffer.from(read.value.data).toString('base64'),
      next,
      running: !record.settled || next < read.value.size,
      exit: exit.value,
      notice: record.notice,
      written: record.written,
    })
  }

  async function settleKeys(): Promise<string[]> {
    const problems: string[] = []
    const keys = await deps.files.keys()
    if (!keys.ok) return [keys.error.detail]
    const turns = Map.groupBy(keys.value, (key) => (key.endsWith('-step') ? key : key.split('-').slice(0, 2).join('-')))
    for (const [turn, held] of turns) {
      // whoever holds the attempt settles it: a start may stand in an install for minutes
      if (inTurn.busy(turn)) continue
      await inTurn(turn, async () => {
        for (const key of held) {
          const done = await current(key)
          if (!done.ok) problems.push(done.error.detail)
        }
      })
    }
    return problems
  }

  return {
    start: (lead, body) => inTurn(turnOf(issueNumber(lead.issue), lead.attempt, body.kind), () => start(lead, body)),
    log: (lead, kind, id, offset) =>
      inTurn(turnOf(issueNumber(lead.issue), lead.attempt, kind), () => log(lead, kind, id, offset)),
    // Reads files alone: the checkouts ask it from inside their own queue, where a wait on this one would not end.
    async runs(issue, attempt, what = 'any') {
      for (const kind of what === 'branch' ? BRANCH_KINDS : LEAD_REQUEST_KINDS) {
        const stored = await deps.files.read(keyOf(issue, attempt, kind))
        // one that cannot be read may run
        if (!stored.ok || (stored.value && !stored.value.settled)) return true
      }
      return false
    },
    settleAll() {
      settling ??= settleKeys().finally(() => {
        settling = undefined
      })
      return settling
    },
  }
}
