import type { GreenStep, StepStart } from '@software-factory/contract'
import { quietStepRefusal } from '../domains/capacity/quiet-window.ts'
import type { CapacityStore } from '../domains/capacity/ports.ts'
import { decideRemote, PREFER_TOLERANCE, tooSmallWhy } from '../domains/capacity/remote.ts'
import {
  isLeadRow,
  LEAD_SHARE,
  leadRowId,
  liveAwayHolders,
  newWaiter,
  rowAlive,
  seenAgain,
  SLOT_LEASE_MS,
  type SlotRow,
} from '../domains/capacity/slots.ts'
import { heldHostWhy } from '../kernel/host-hold.ts'
import { LEAD_CONTAINER_PATHS, leadKey } from '../kernel/lead-layout.ts'
import { ok, type PortError, type Result } from '../kernel/result.ts'
import { type IssueId, issueNumber } from '../kernel/ids.ts'
import { hostLabel, MINI } from '../kernel/step-hosts.ts'
import {
  declaredRemoteStep,
  giveSlotBack,
  grantView,
  hostHolders,
  hostsOf,
  inBox,
  liveOn,
  nameOf,
  namedByMake,
  ownerIn,
  pressureLine,
  projectsOf,
  recordStepCost,
  stepBenchOn,
  stepLedger,
  recordStepStart,
  runLimitMs,
  type SlotDeps,
  type SlotGrant,
  type StepHostDep,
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
 * Where the lead's directory stands as the mini reads it: the attempt's worktree of its project's repo, so its step is
 * sized and stored as that project's (`stepNameOf`), and what looks for a slot of that worktree finds it (`slotLiveIn`).
 * Anything outside its checkout reads as the checkout.
 */
function leadCwd(
  projects: Projects,
  lead: SlotCaller,
  worktree: string | null,
  cwd: string | undefined,
): string | undefined {
  const project = projects.find((one) => one.name === lead.repo)
  if (project === undefined) return cwd
  const key = leadKey(issueNumber(lead.issue), lead.attempt)
  const work = LEAD_CONTAINER_PATHS.work(key)
  const rest = cwd?.startsWith(`${work}/`) ? cwd.slice(work.length) : ''
  return `${worktree ?? `${project.repo}/.claude/worktrees/${key}`}${rest}`
}

const placeOf = (deps: PlanningDeps, lead: SlotCaller) =>
  deps.uow.run<{ host: string | null; worktree: string | null }, PortError>(async ({ capacity }) =>
    ok(await capacity.leadPlace(lead.issue, lead.attempt)),
  )

/**
 * The other step hosts that would take a lead's step now, as a step the mini sends off would be weighed: declared
 * `remote: true`, admitted, large enough, not held, not benched for the step, and with room by its reading. Never the mini.
 */
async function hostsWithRoom(input: {
  deps: SlotDeps
  capacity: CapacityStore
  projects: Projects
  hosts: readonly StepHostDep[]
  own: string
  others: readonly SlotRow[]
  sizeOf: ReturnType<typeof stepSizer>
  request: Parameters<typeof touchSlot>[1]
  now: Date
}): Promise<{ name: string; spare: boolean }[]> {
  const { deps, capacity, projects, sizeOf, request, now } = input
  const step = await sizeOf(request.name, request.cwd)
  const owner = ownerIn(projects, request.cwd)
  const faults = await capacity.hostStartFaults()
  const ledger = await stepLedger(capacity, deps, { key: step.key, owner }, now)
  const found: { name: string; spare: boolean }[] = []
  for (const host of input.hosts) {
    const name = nameOf(host)
    if (name === input.own) continue
    const spec = declaredRemoteStep({
      owner,
      key: step.key,
      typed: step.loose,
      host,
      box: inBox(deps.boxProjects, owner),
      // what the mini's placement will read off the same call: an install or a host tool may keep it off a host
      input: {
        remote: true,
        installs: request.installs,
        hostTool: request.hostTool,
        browser: request.browser,
        repoBun: request.repoBun,
      },
    })
    if (spec === null || typeof spec === 'string' || spec.learned) continue
    // benched there, the mini's placement would refuse it and the step would only lose its place here
    if (stepBenchOn(ledger, { host: name, branch: request.branch, now }) !== null) continue
    const probed = host.probe.latest(liveOn.get(host) ?? null)
    const holding = liveAwayHolders(input.others, now).filter((one) => one.host === name)
    const room = decideRemote({
      host: name,
      pressure: await pressureLine(capacity, host, now),
      reading: probed?.reading ?? null,
      now,
      holders: await hostHolders(holding, probed, sizeOf),
      step: { peakMib: step.mib, cores: step.cores },
      // the mini's placement reads the copy's own bytes when it places the step
      copyExists: true,
      offer: probed?.offer,
      heldWhy: heldHostWhy(faults, { host: name, holding: holding.filter((row) => !isLeadRow(row)).length, now }),
    })
    if (room.grant && probed && tooSmallWhy(probed.reading, spec.minMib, name) === null)
      found.push({ name, spare: spec.spare })
  }
  return found
}

/**
 * One slot call of a lead on another machine. Its step runs in its container, so it joins the line of its attempt's host,
 * never the mini's, and is granted by the fit of a step sent there (`decideRemote`) within the leads' share of the
 * machine. The answer reads as a local grant: the command runs where the caller stands. What the caller says about
 * placement (pin, not on, off the mini, remote) or a merge window (`landing`) is ignored.
 *
 * A step the caller can relay (`relay`, a declared `remote: true` step) is sent off instead when the lead's host would
 * make it wait, or its learned run there is over `PREFER_TOLERANCE` times that on another host, and another step host has
 * room now: the answer says `relay`, holds nothing, and the mini's placement picks the host.
 */
export async function touchLeadSlot(
  deps: SlotDeps,
  request: Parameters<typeof touchSlot>[1] & { relay?: boolean | undefined },
  lead: SlotCaller,
): Promise<Result<SlotGrant, PortError>> {
  const place = await placeOf(deps, lead)
  if (!place.ok) return place
  const attemptHost = place.value.host
  const projects = await projectsOf(deps)
  const cwd = leadCwd(projects, lead, place.value.worktree, request.cwd)
  const input = namedByMake(projects, {
    ...request,
    cwd,
    id: leadRowId(issueNumber(lead.issue), lead.attempt, request.id),
  })
  const runMs = runLimitMs(projects, input)
  const hosts = hostsOf(deps.remote)
  const host = hosts.find((one) => nameOf(one) === attemptHost)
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
      host: attemptHost,
    }
    let away: (() => Promise<{ name: string; spare: boolean }[]>) | undefined
    /** The step is to go off this host: it leaves the line here and holds nothing. */
    const sendOff = async (to: readonly { name: string }[], why: string): Promise<Result<SlotGrant, PortError>> => {
      await capacity.saveSlots(others, now)
      const names = to.map((one) => hostLabel(one.name)).join(', ')
      return ok({
        ...grantView(row, runMs),
        id: request.id,
        host: MINI,
        remote: null,
        relay: true,
        why: `${why}; room on ${names}`,
      })
    }
    const wait = async (why: string): Promise<Result<SlotGrant, PortError>> => {
      const to = (await away?.()) ?? []
      if (to.length > 0) return sendOff(to, why)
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
      const sizeOf = stepSizer({ deps, capacity, projects, hosts, now })
      if (request.relay === true)
        away = () => hostsWithRoom({ deps, capacity, projects, hosts, own: name, others, sizeOf, request: input, now })
      const ahead = others.filter(
        (one) => isLeadRow(one) && one.host === name && one.slot === null && one.requestedAt < row.requestedAt,
      ).length
      if (ahead > 0) return wait(`${ahead} steps of leads on ${name} are ahead`)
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
      // it has room here: sent off only where its learned runs say another host ends it sooner
      const own = step.awayRunMs.get(name) ?? null
      const sooner =
        own === null
          ? []
          : ((await away?.()) ?? []).filter((one) => {
              const there = step.awayRunMs.get(one.name) ?? null
              return !one.spare && there !== null && own > there * PREFER_TOLERANCE
            })
      if (sooner.length > 0) return sendOff(sooner, `${hostLabel(name)} ends this step later than another host`)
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
  const place = await placeOf(deps, lead)
  if (!place.ok) return place
  const { host, worktree } = place.value
  if (host === null) return ok(true)
  const cwd = leadCwd(await projectsOf(deps), lead, worktree, input.cwd)
  return recordStepStart(deps, { ...input, host, ...(cwd === undefined ? {} : { cwd }) })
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
  const place = await placeOf(deps, lead)
  if (!place.ok) return place
  const { host, worktree } = place.value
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
  const cwd = leadCwd(await projectsOf(deps), lead, worktree, input.cwd)
  return recordStepCost(deps, {
    ...measured,
    host: host ?? undefined,
    leadContainer: true,
    ...(cwd === undefined ? {} : { cwd }),
  })
}
