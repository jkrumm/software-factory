/**
 * A lead on another machine cannot land or deploy: the mini does it for it. One request per attempt and kind runs at a
 * time, in a terminal of its own, and a repeat attaches to it. After a land ended, however it ended, the branches are
 * written back to the host before the lead is told.
 */
import type { LeadRequestAnswer, LeadRequestBody, LeadRequestKind, LeadRequestLog } from '@software-factory/contract'
import { landFlagRefusal, LEAD_REQUEST_KINDS } from '@software-factory/contract'
import type {
  LeadAttempt,
  LeadCheckout,
  LeadCheckouts,
  LeadRequestFiles,
  LeadRequestRecord,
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
  /** whether a request of the attempt has not ended: its twin then stays where it is */
  runs(issue: number, attempt: number): Promise<boolean>
  /** settles the ended requests nobody reads; the sentences say what could not be done */
  settleAll(): Promise<string[]>
}

export interface LeadRequestDeps {
  checkouts: Pick<LeadCheckouts, 'twin' | 'giveBack'>
  terminals: RequestTerminals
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

const keyOf = (issue: number, attempt: number, kind: LeadRequestKind) => `${issue}-${attempt}-${kind}`
const refused = (detail: string) => err<LeadRequestError>({ kind: 'refused', detail })
const unavailable = (error: PortError) => err<LeadRequestError>({ kind: 'unavailable', detail: error.detail })

export function leadRequests(deps: LeadRequestDeps): LeadRequests {
  /** One call at a time per attempt: two starts must not both see nothing running. */
  const inTurn = serialized()
  const attemptKey = (issue: number, attempt: number) => `${issue}-${attempt}`
  let settling: Promise<string[]> | undefined

  async function save(key: string, record: LeadRequestRecord): Promise<Result<LeadRequestRecord>> {
    const written = await deps.files.write(key, record)
    return written.ok ? ok(record) : written
  }

  /** The record brought up to date: an ended command is settled, a land's branches written back first. */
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
    if (record.kind !== 'land') return save(key, { ...record, settled: true })
    // by time and not by call: a waiting lead asks every second
    if (record.retryAt !== null && deps.now().getTime() < Date.parse(record.retryAt)) return ok(record)
    const back = await deps.checkouts.giveBack(record.checkout)
    if (back.ok) return save(key, { ...record, settled: true, written: back.value })
    const tries = record.tries + 1
    const pause = (deps.retryMs ?? GIVE_BACK_PAUSE_MS) * 2 ** record.tries
    const retryAt = new Date(deps.now().getTime() + pause).toISOString()
    if (tries < GIVE_BACK_TRIES) return save(key, { ...record, tries, retryAt })
    const notice = `the mini could not write the branch back to the host: ${back.error.detail}`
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
  })

  async function start(
    lead: RequestingLead,
    body: LeadRequestBody,
  ): Promise<Result<LeadRequestAnswer, LeadRequestError>> {
    if (body.project !== undefined && body.project !== lead.repo)
      return refused(`it deploys its own project ${lead.repo}, not ${body.project}`)
    const wrong =
      body.kind === 'land' ? landFlagRefusal(body.flags) : body.flags.length ? 'a deploy takes no flag' : null
    if (wrong) return refused(wrong)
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

    const other = LEAD_REQUEST_KINDS.filter((kind) => kind !== body.kind)
    const key = keyOf(checkout.issue, checkout.attempt, body.kind)
    const last = await current(key)
    if (!last.ok) return unavailable(last.error)
    if (last.value && !last.value.settled) return ok(answer(last.value, true))
    for (const kind of other) {
      const running = await current(keyOf(checkout.issue, checkout.attempt, kind))
      if (!running.ok) return unavailable(running.error)
      if (running.value && !running.value.settled)
        return refused(`a ${kind} of this attempt runs: ask again when it ended`)
    }

    let cwd = checkout.repo
    let head: string | null = null
    let command: string[] = [
      deps.factoryBin,
      'deploy-lock',
      '--project',
      lead.repo,
      '--',
      'make',
      '-B',
      '-C',
      checkout.repo,
      'deploy',
    ]
    if (body.kind === 'land') {
      // fetches what the lead pushed, so the twin holds it
      const twin = await deps.checkouts.twin(checkout)
      if (!twin.ok) return unavailable(twin.error)
      cwd = twin.value.path
      head = twin.value.head
      command = [deps.factoryBin, 'land', ...body.flags]
    }

    const record: LeadRequestRecord = {
      id: `${key}-${deps.now().getTime().toString(36)}`,
      kind: body.kind,
      flags: body.flags,
      head,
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
      argv: ['/bin/sh', '-c', WRAPPER, 'factory-request', log, exit, ...command],
      cwd,
      env: {
        FACTORY_TOKEN: deps.agentToken,
        ...(deps.apiUrl ? { FACTORY_URL: deps.apiUrl } : {}),
        // no lead's session and no socket: nothing hands the land over, and no hook reports it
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
    const turns = Map.groupBy(keys.value, (key) => key.split('-').slice(0, 2).join('-'))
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
    start: (lead, body) => inTurn(attemptKey(issueNumber(lead.issue), lead.attempt), () => start(lead, body)),
    log: (lead, kind, id, offset) =>
      inTurn(attemptKey(issueNumber(lead.issue), lead.attempt), () => log(lead, kind, id, offset)),
    // Reads files alone: the checkouts ask it from inside their own queue, where a wait on this one would not end.
    async runs(issue, attempt) {
      for (const kind of LEAD_REQUEST_KINDS) {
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
