import type { GreenStep, StepStart } from '@software-factory/contract'
import { quietStepRefusal } from '../domains/capacity/quiet-window.ts'
import { decideRemote } from '../domains/capacity/remote.ts'
import {
  isLeadRow,
  LEAD_SHARE,
  leadRowId,
  liveAwayHolders,
  rowAlive,
  seenAgain,
  SLOT_LEASE_MS,
  type SlotRow,
} from '../domains/capacity/slots.ts'
import { LEAD_CONTAINER_PATHS, leadKey } from '../kernel/lead-layout.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { MINI } from '../kernel/step-hosts.ts'
import {
  giveSlotBack,
  grantView,
  hostHolders,
  hostsOf,
  liveOn,
  nameOf,
  namedByMake,
  newWaiter,
  ownerIn,
  pressureLine,
  projectsOf,
  recordStepCost,
  recordStepStart,
  runLimitMs,
  type SlotDeps,
  type SlotGrant,
  stepSizer,
  type touchSlot,
} from './capacity-slots.ts'
import type { PlanningDeps } from './planning-deps.ts'

/** The lead on another machine a slot call comes from: its attempt and project, by the socket it arrived on. */
export interface SlotCaller {
  issue: IssueId
  attempt: number
  repo: string
}

type Projects = Awaited<ReturnType<typeof projectsOf>>

/**
 * Where the lead's directory stands as the mini reads it: a worktree of its project's repo named for the attempt, so its
 * step is sized and stored as that project's (`stepNameOf`). Anything outside its checkout reads as the checkout.
 */
function leadCwd(projects: Projects, lead: SlotCaller, cwd: string | undefined): string | undefined {
  const project = projects.find((one) => one.name === lead.repo)
  if (project === undefined) return cwd
  const key = leadKey(issueNumber(lead.issue), lead.attempt)
  const work = LEAD_CONTAINER_PATHS.work(key)
  const rest = cwd?.startsWith(`${work}/`) ? cwd.slice(work.length) : ''
  return `${project.repo}/.claude/worktrees/${key}${rest}`
}

const hostOfAttempt = (deps: PlanningDeps, lead: SlotCaller): Promise<Result<string | null, PortError>> =>
  deps.uow.run(async ({ capacity }) => ok(await capacity.leadHost(lead.issue, lead.attempt)))

/**
 * One slot call of a lead on another machine. Its step runs in its container, so it joins the line of its attempt's host,
 * never the mini's, and is granted by the fit of a step sent there (`decideRemote`) within the leads' share of the
 * machine. The answer reads as a local grant: the command runs where the caller stands. What the caller says about
 * placement (pin, not on, off the mini, remote) or a merge window (`landing`) is ignored.
 */
export async function touchLeadSlot(
  deps: SlotDeps,
  request: Parameters<typeof touchSlot>[1],
  lead: SlotCaller,
): Promise<Result<SlotGrant, PortError>> {
  const projects = await projectsOf(deps)
  const cwd = leadCwd(projects, lead, request.cwd)
  const input = namedByMake(projects, {
    ...request,
    cwd,
    id: leadRowId(issueNumber(lead.issue), lead.attempt, request.id),
  })
  const runMs = runLimitMs(projects, input)
  const hosts = hostsOf(deps.remote)
  const attemptHost = await hostOfAttempt(deps, lead)
  if (!attemptHost.ok) return attemptHost
  const host = hosts.find((one) => nameOf(one) === attemptHost.value)
  const probed = host?.probe.latest(liveOn.get(host) ?? null) ?? null
  const answer = (row: SlotRow): Result<SlotGrant, PortError> =>
    // the caller's own id back, and "mini" for where it stands: a host's name would send the command there
    ok({ ...grantView(row, runMs), id: request.id, host: MINI, remote: null })

  return deps.uow.run(async ({ capacity }): Promise<Result<SlotGrant, PortError>> => {
    await capacity.lock()
    const now = deps.clock.now()
    const stored = await capacity.slots()
    const alive = stored.filter((row) => rowAlive(row, now))
    const others = alive.filter((row) => row.id !== input.id)
    const mine = stored.find((row) => row.id === input.id && (rowAlive(row, now) || input.holding === true))
    const save = (row: SlotRow) => capacity.saveSlots([...others, row], now)
    if (mine !== undefined && mine.slot !== null) {
      const renewed = seenAgain(mine, input, now)
      await save(renewed)
      return answer(renewed)
    }
    const row: SlotRow = {
      ...(mine === undefined ? newWaiter(input, now) : seenAgain(mine, input, now)),
      host: attemptHost.value,
    }
    const wait = async (why: string): Promise<Result<SlotGrant, PortError>> => {
      const waiter: SlotRow = { ...row, why, whyKind: 'slots' }
      // a waiter on no step host would stand in the mini's line
      if (waiter.host === null || waiter.host === undefined) await capacity.saveSlots(others, now)
      else await save(waiter)
      return answer(waiter)
    }
    if (host === undefined) return wait('the host of this attempt is not among the step hosts')
    const name = nameOf(host)
    const holders = liveAwayHolders(others, now).filter((one) => one.host === name)
    // a step that already runs (its lease lapsed while the server was away) keeps running, so it takes its slot back
    if (input.holding !== true) {
      const quiet = quietStepRefusal((await capacity.queueStates(now)).quiet, now, ownerIn(projects, input.cwd)?.name)
      // refused by the window, it leaves the line: a row from before it would stand in front of the window project's steps
      if (quiet !== null) {
        await capacity.saveSlots(others, now)
        return answer({ ...row, why: quiet, whyKind: 'slots' })
      }
      const ahead = others.filter(
        (one) => isLeadRow(one) && one.host === name && one.slot === null && one.requestedAt < row.requestedAt,
      ).length
      if (ahead > 0) return wait(`${ahead} steps of leads on ${name} are ahead`)
      const sizeOf = stepSizer({ deps, capacity, projects, hosts, now })
      const step = await sizeOf(input.name, input.cwd)
      const room = decideRemote({
        host: name,
        pressure: await pressureLine(capacity, host, now),
        reading: probed?.reading ?? null,
        now,
        holders: await hostHolders(holders, probed, sizeOf),
        step: { peakMib: step.mib, cores: step.cores },
        copyExists: true,
        offer: probed?.offer,
      })
      if (!room.grant) return wait(room.why)
      const ofLeads = await hostHolders(holders.filter(isLeadRow), probed, sizeOf)
      const reading = probed?.reading
      // the first step of a lead is held by the fit alone: one larger than the share would else never run
      if (reading && ofLeads.length > 0) {
        const mib = ofLeads.reduce((sum, one) => sum + one.peakMib, step.mib)
        const cores = ofLeads.reduce((sum, one) => sum + one.cores, step.cores)
        if (mib > reading.ramMib * LEAD_SHARE || cores > reading.cores * LEAD_SHARE)
          return wait(`the leads on ${name} run ${ofLeads.length} steps in their share of the machine`)
      }
    }
    const numbers = new Set(holders.filter(isLeadRow).map((one) => one.slot))
    let slot = 1
    while (numbers.has(slot)) slot += 1
    const granted: SlotRow = {
      ...row,
      slot,
      leasedUntil: new Date(now.getTime() + SLOT_LEASE_MS),
      grantedAt: now,
      runMs,
      why: null,
      whyKind: null,
    }
    await save(granted)
    if (mine !== undefined) {
      await capacity.recordSlotWait({
        at: now,
        name: granted.name,
        repo: ownerIn(projects, input.cwd)?.repo ?? null,
        cwd: granted.cwd,
        outcome: 'granted',
        waitMs: Object.values(granted.waitSplit).reduce((sum, ms) => sum + ms, 0),
        split: granted.waitSplit,
        host: name,
      })
    }
    await capacity.recordPlacement({ at: now, name: granted.name, host: name, reason: name })
    return answer(granted)
  })
}

export const giveLeadSlotBack = (deps: PlanningDeps, id: string, lead: SlotCaller) =>
  giveSlotBack(deps, leadRowId(issueNumber(lead.issue), lead.attempt, id))

/** A lead's container is not trusted, so it is handed no earlier run and its own are never handed on. */
export const LEAD_GREEN: GreenStep = { green: null, red: null }

/** A start report of a remote lead: its attempt's host, whatever the body says. */
export async function recordLeadStepStart(
  deps: PlanningDeps,
  input: StepStart,
  lead: SlotCaller,
): Promise<Result<true, PortError>> {
  const host = await hostOfAttempt(deps, lead)
  if (!host.ok) return host
  if (host.value === null) return ok(true)
  const cwd = leadCwd(await projectsOf(deps), lead, input.cwd)
  return recordStepStart(deps, { ...input, host: host.value, ...(cwd === undefined ? {} : { cwd }) })
}

/**
 * A finished step of a remote lead, stored on its attempt's host. It sizes the step like any run; what would answer a
 * later call, prove the step off the mini or file a signal is left out.
 */
export async function recordLeadStepCost(
  deps: PlanningDeps,
  input: Parameters<typeof recordStepCost>[1],
  lead: SlotCaller,
): Promise<Result<true, PortError>> {
  const host = await hostOfAttempt(deps, lead)
  if (!host.ok) return host
  const {
    tree: _tree,
    commandKey: _key,
    disagreed: _disagreed,
    disagreement: _disagreement,
    disagreedWith: _with,
    redTrusted: _trusted,
    placementFault: _fault,
    ...measured
  } = input
  const cwd = leadCwd(await projectsOf(deps), lead, input.cwd)
  return recordStepCost(deps, {
    ...measured,
    host: host.value ?? undefined,
    leadContainer: true,
    ...(cwd === undefined ? {} : { cwd }),
  })
}
