import type { Effort, Tier } from '@software-factory/contract'
import type { TerminalInfo, Terminals } from '../domains/leads/ports.ts'
import { clearDue, lastHookAt, lastStartAt, memberAccount, memberWall, restartsOf } from '../domains/team/keep.ts'
import type { TeamStore } from '../domains/team/ports.ts'
import { type Pause, pausedBy, pauseState, type TeamEvent } from '../domains/team/record.ts'
import { type RunningShift, shiftWakes, type TeamConfig, type Wake } from '../domains/team/wakes.ts'
import { type Clock, ownerDayStart } from '../kernel/clock.ts'
import { memberKey, memberRole, type MemberName } from '../kernel/events.ts'
import { key as eventKey } from '../kernel/keys.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import type { TeamWakes } from './team-wakes.ts'
import type { TeamUses } from './team.ts'
import type { UnitOfWork } from './unit-of-work.ts'

/**
 * A team member's shifts (rows tm-member-runtime and tm-member-keep). A member is one Claude Code session in its own tab of the factory's space,
 * started on its first wake and never before, in a folder of its own and never a checkout: its charter is the system prompt,
 * the edit tools are refused by Claude Code, what its shell writes lands in that folder, and it calls the API with its own derived token. A shift is one message typed into it, "Shift N. Wake: <reasons>.
 * Packet: <path>." and the
 * command that closes it (`factory team log`), the packet a file put beside the tab.
 *
 * Keeping it alive: a shift with no hook event and no screen change for the idle limit is closed as failed (an idle
 * watchdog, never a turn or a wall-clock cap), and one whose turn never ended is interrupted and its session replaced. A
 * session that is gone, or refused by its account's wall, starts again (the wall on another account) and is sent the
 * running shift's line. After a shift that left more context than the bound, `/clear` is typed before the next one, never
 * during one. A pause interrupts the running shift and starts nothing, so whoever runs the pass runs it at least every
 * 30 seconds. Between shifts a session that began before today's owner day is closed by the next wake, so the wake starts
 * a fresh one on the role table's seat, charter and installed Claude Code; a session still working or holding the owner's
 * draft is kept. A session is never resumed and never compacted: the record is its memory. No model is called here.
 */

/** Each member's display name: its tab in the factory's space and its packet's heading. */
export const MEMBER_TABS: Readonly<Record<MemberName, string>> = {
  'queue-manager': 'Queue Manager',
  'basalt-maintainer': 'Basalt Maintainer',
  'throughput-manager': 'Throughput Manager',
}

/**
 * The shift members (row tm-bm-live): woken by a change, a few times a day at most, so the tab is closed once the shift's
 * line is written, its turn has ended and no shift is due. The others keep a standing tab.
 */
const SHIFT_MEMBERS: ReadonlySet<MemberName> = new Set(['basalt-maintainer', 'throughput-manager'])

/**
 * What a member may not do with Claude Code's own tools: it reads and calls `factory`, it never edits a file. Its shell stays
 * a write path, which is why it starts in a folder of its own.
 */
const MEMBER_DISALLOWED_TOOLS = ['Edit', 'Write', 'NotebookEdit'] as const

/** The member's charter in the factory's checkout. */
const charterPath = (home: string, member: MemberName): string => `${home}/team/${member}.md`

/** How long a wall's account is left out by name: by then the picker's own readings carry the mark on it. */
const WALL_EXCLUDE_MS = 15 * 60_000
/** How often the sessions of one shift are started again before the shift is closed as failed. */
const MAX_RESTARTS = 3
/** No hook event and no screen change this long closes the shift as failed. */
const MEMBER_IDLE_MS = 20 * 60_000
/** How long the core may hold a shift's line for the owner's draft in the tab (its `draft_wait` is 60 s), and its quiet pause. */
const OWNER_DRAFT_HOLD_MS = 75_000
/** How often a pass reads a member's spend again: the usage record is behind by more. */
const BUDGET_EVERY_MS = 5 * 60_000

export interface TeamShiftDeps {
  clock: Clock
  wakes: Pick<TeamWakes, 'next' | 'open' | 'running' | 'checkBudget'>
  /** `team log`: the watchdog closes a silent shift with it */
  log: TeamUses['log']
  terminals: Pick<
    Terminals,
    'find' | 'start' | 'type' | 'put' | 'nameTab' | 'screen' | 'interrupt' | 'close' | 'holdsDraft'
  >
  /** the team record: the member's hooks, starts and clears */
  uow: UnitOfWork<{ team: TeamStore }>
  /** a row of the role table (`member-<name>`) */
  role(name: string): Promise<Result<{ tier: Tier; effort: Effort; program?: string }>>
  /** the factory's main checkout: the tab's space, and where the charters are read from; never a member's folder */
  home(): Promise<Result<string>>
  /** an empty folder outside every checkout, which a fresh session starts in (`adapters/leads/member-folder.ts`) */
  folder(member: MemberName): Promise<Result<string>>
  /** the account a fresh session starts on, never `except` (the one at its wall); null when none is open */
  account(except: string | null): Promise<Result<string | null>>
  /** `config/team.json`: the context a closed shift may leave in the session before it is cleared */
  clearAboveTokens: number
  /** `config/team.json`: the members with a bound of their own */
  clearAboveTokensOf?: TeamConfig['clearAboveTokensOf']
  /** the member's derived token (`kernel/member-token.ts`) */
  token(member: MemberName): string
  /** the shift's packet; absent: the wake section alone (`wakePacket`) */
  packet?: ShiftPacket
  /** `MEMBER_IDLE_MS` unless a test says otherwise */
  idleMs?: number
}

export type ShiftPass =
  /** no wake is due and no shift runs: nothing was started or typed */
  | { did: 'idle' }
  /** the shift's line was typed into the tab */
  | { did: 'sent'; shift: string; terminal: string }
  /** the shift is open and its line not yet typed (no session, no account, the agent busy): the next pass tries again */
  /** `failed`: something broke (a session not started, a line not put); else it waits for the member's prompt */
  | { did: 'waiting'; shift: string | null; why: string; failed?: true }
  /** the shift runs and the tab shows output, or not for long enough */
  | { did: 'running'; shift: string }
  /** the server closed the shift as failed: silent, hung, paused or started again too often */
  | { did: 'failed'; shift: string }
  /** `/clear` was typed after shift `shift` */
  | { did: 'cleared'; shift: string }
  /** a shift member's tab was closed: nothing is due */
  | { did: 'closed' }

export type ShiftPacket = (input: {
  member: MemberName
  shift: string
  wakes: readonly Wake[]
}) => Promise<Result<string>>

/** The packet of a runner given no packet reader: the shift's wakes, as facts. */
export function wakePacket(input: { member: MemberName; shift: string; wakes: readonly Wake[] }): string {
  const lines = input.wakes.map((wake) => `- ${wake.reason} (\`${wake.key}\`, ${wake.kind} ${wake.at.toISOString()})`)
  return [`# Shift ${input.shift} of ${input.member}`, '', '## Wake', '', ...lines, ''].join('\n')
}

/** How a shift closes, said in every message: a cleared or fresh session keeps no memory of it. */
export const SHIFT_CLOSE =
  'End it with factory team log --end-state <acted|nothing|handed|needs-owner|failed> --line "<your line>"; a line only written as your answer is not recorded.'

/** The one message of a shift. */
export const shiftLine = (shift: string, wakes: readonly Wake[], packet: string): string =>
  `Shift ${shift}. Wake: ${wakes.map((wake) => wake.reason).join('; ')}. Packet: ${packet}. ${SHIFT_CLOSE}`

const turnEnded = (status: string | null | undefined): boolean => status === 'idle' || status === 'done'

interface Pending {
  shift: string
  wakes: readonly Wake[]
}

interface Quiet {
  shift: string
  /** what the tab showed (terminal, turn, status, screen) and when its hooks last spoke; a change is output */
  seen: string
  since: number
}

/**
 * The shift runner. Its memory (the line not yet typed, the tab's last change) is this process's: after a restart a shift
 * whose line was never typed shows no output and is closed by the watchdog, and its wakes are the record's.
 */
export function teamShifts(deps: TeamShiftDeps) {
  const idleMs = deps.idleMs ?? MEMBER_IDLE_MS
  const minutes = Math.round(idleMs / 60_000)
  const pending = new Map<MemberName, Pending>()
  const quiet = new Map<MemberName, Quiet>()
  const priced = new Map<MemberName, number>()
  /** the shifts whose line this process typed: their silence is counted from what it saw, not from the record */
  const typedHere = new Set<string>()

  /** Writes the member's budget events when due, so a shift that runs past its budget is stopped by the pause below. */
  async function price(member: MemberName): Promise<void> {
    const now = deps.clock.now().getTime()
    if (now - (priced.get(member) ?? Number.NEGATIVE_INFINITY) < BUDGET_EVERY_MS) return
    // a failed write is tried again by the next pass; the budget never holds up a shift
    if ((await deps.wakes.checkBudget(member)).ok) priced.set(member, now)
  }

  const record = (): Promise<Result<TeamEvent[]>> => deps.uow.run(async ({ team }) => ok(await team.events()))
  const write = (event: TeamEvent): Promise<Result<boolean>> =>
    deps.uow.run(async ({ team }) => ok(await team.append(event)))

  /** The member's running agent, if any. */
  async function liveTab(member: MemberName): Promise<Result<TerminalInfo | undefined>> {
    const found = await deps.terminals.find(memberKey(member))
    return found.ok ? ok(found.value.find((terminal) => terminal.live && terminal.agent)) : found
  }

  /** The account a fresh session starts on: a wall's account is left out for `WALL_EXCLUDE_MS` after the wall. */
  const freshAccount = (wall: { account: string | null; at: Date } | null) =>
    deps.account(wall && deps.clock.now().getTime() - wall.at.getTime() < WALL_EXCLUDE_MS ? wall.account : null)

  /**
   * The member's live session, else a fresh one: never a resume. A session at its account's wall is closed and started on
   * another account; with none open it is left as it is. `shift`: the running shift it is started again for; `stale`: the
   * session it replaces began before today's owner day (`staleSession`), closed here once its own checks pass.
   */
  async function session(
    member: MemberName,
    { shift, hung, stale }: { shift?: string; hung?: boolean; stale?: boolean } = {},
  ): Promise<Result<TerminalInfo>> {
    const key = memberKey(member)
    const [live, events] = await Promise.all([liveTab(member), record()])
    if (!live.ok) return live
    if (!events.ok) return events
    const wall = memberWall(events.value, member)
    if (live.value && !wall && !stale) return ok(live.value)
    const [home, role, account] = await Promise.all([deps.home(), deps.role(memberRole(member)), freshAccount(wall)])
    if (!home.ok) return home
    if (!role.ok) return role
    if (!account.ok) return account
    if (account.value === null) return err(portError('refused', 'no account is open for a fresh session'))
    if (live.value && stale) {
      // the preflight above awaited: a stale session is closed only while it is still empty and idle
      const still = await emptyAndIdle(member)
      if (!still.ok) return still
      if (!still.value) return ok(live.value)
    }
    if (live.value) {
      const closed = await deps.terminals.close(key)
      if (!closed.ok) return closed
    }
    // Only now: no session runs in the folder that is emptied.
    const folder = await deps.folder(member)
    if (!folder.ok) return folder
    const started = await deps.terminals.start({
      key,
      cwd: folder.value,
      space: home.value,
      prompt: '',
      tier: role.value.tier,
      effort: role.value.effort,
      ...(role.value.program ? { program: role.value.program } : {}),
      account: account.value,
      tabName: MEMBER_TABS[member],
      member: {
        charter: charterPath(home.value, member),
        disallowedTools: MEMBER_DISALLOWED_TOOLS,
        token: deps.token(member),
        usageLane: key,
        role: memberRole(member),
      },
    })
    if (!started.ok) return started
    if (started.value.tab) await deps.terminals.nameTab({ tab: started.value.tab, name: MEMBER_TABS[member] })
    const at = deps.clock.now()
    const recorded = await write({
      key: eventKey('tab', member, started.value.address, at.getTime()),
      member,
      at,
      kind: 'tab_started',
      payload: {
        account: account.value,
        why: hung
          ? 'hung'
          : wall
            ? 'wall'
            : stale
              ? 'stale'
              : memberAccount(events.value, member) === null || (SHIFT_MEMBERS.has(member) && !shift)
                ? 'wake'
                : 'gone',
        ...(shift ? { shift } : {}),
      },
    })
    return recorded.ok ? started : recorded
  }

  /** Between turns with no owner draft in its box: a session the server may close. */
  async function emptyAndIdle(member: MemberName): Promise<Result<boolean>> {
    const live = await liveTab(member)
    if (!live.ok) return live
    if (!live.value || !turnEnded(live.value.status)) return ok(false)
    const draft = await deps.terminals.holdsDraft(memberKey(member), { owner: true })
    if (!draft.ok) return draft
    return ok(!draft.value)
  }

  /**
   * Between shifts, whether a standing session began before today's owner day, is empty and idle, and a fresh session can
   * start on an open account: the wake that follows replaces it (`session`, `stale`). A turn still working, the owner's
   * draft, or no open account keeps it.
   */
  async function staleSession(member: MemberName): Promise<Result<boolean>> {
    const events = await record()
    if (!events.ok) return events
    const started = lastStartAt(events.value, member)
    if (!started || started.getTime() >= ownerDayStart(deps.clock.now()).getTime()) return ok(false)
    const idle = await emptyAndIdle(member)
    if (!idle.ok || !idle.value) return idle
    const account = await freshAccount(memberWall(events.value, member))
    if (!account.ok) return account
    return ok(account.value !== null)
  }

  /** Puts the packet beside the tab and types the line; a busy agent or a missing session leaves it for the next pass. */
  async function deliver(member: MemberName, shift: Pending): Promise<Result<ShiftPass>> {
    const waiting = (why: string) => ok<ShiftPass>({ did: 'waiting', shift: shift.shift, why })
    const failed = (why: string) => ok<ShiftPass>({ did: 'waiting', shift: shift.shift, why, failed: true })
    const terminal = await session(member, { shift: shift.shift })
    if (!terminal.ok) return failed(terminal.error.detail)
    const text = deps.packet
      ? await deps.packet({ member, shift: shift.shift, wakes: shift.wakes })
      : ok(wakePacket({ member, ...shift }))
    if (!text.ok) return failed(`the packet: ${text.error.detail}`)
    const address = terminal.value.address
    const path = await deps.terminals.put({ terminal: address, name: `shift-${shift.shift}.md`, text: text.value })
    if (!path.ok) return failed(`the packet could not be put beside the tab: ${path.error.detail}`)
    const typed = await deps.terminals.type({
      terminal: address,
      text: shiftLine(shift.shift, shift.wakes, path.value),
      force: false,
      idle: true,
      holdMs: OWNER_DRAFT_HOLD_MS,
    })
    // An uncertain send may have reached the member: it is not typed twice, and the watchdog ends a shift that never began.
    const uncertain = !typed.ok && typed.error.detail.startsWith('uncertain')
    if (!typed.ok && !uncertain) return failed(typed.error.detail)
    if (typed.ok && typed.value === 'busy') return waiting('the member is not at its prompt')
    pending.delete(member)
    quiet.delete(member)
    typedHere.add(`${member}:${shift.shift}`)
    return ok({ did: 'sent', shift: shift.shift, terminal: address })
  }

  /**
   * How long the member has shown no output during `shift`: the same terminal, turn, status and screen, and no hook event.
   * A change starts the count again; a missing session is one unchanging state. A restart forgets what the tab showed, so
   * for a turn that has ended the count starts from the record (the shift's start or the last hook, `began`): deploys closer
   * together than the limit would otherwise keep a silent shift open for good. A working turn is counted from now.
   */
  async function quietFor(member: MemberName, shift: string, began?: Date): Promise<Result<number>> {
    const [live, events] = await Promise.all([liveTab(member), record()])
    if (!live.ok) return live
    if (!events.ok) return events
    const screen = live.value ? await deps.terminals.screen(live.value.address) : ok('')
    if (!screen.ok) return screen
    const tab = live.value ? [live.value.address, live.value.turn, live.value.status] : []
    const hookAt = lastHookAt(events.value, member)
    const seen = JSON.stringify([...tab, screen.value, hookAt])
    const now = deps.clock.now().getTime()
    const last = quiet.get(member)
    if (!last || last.shift !== shift || last.seen !== seen) {
      const since =
        !last && turnEnded(live.value?.status) && began ? Math.max(began.getTime(), hookAt?.getTime() ?? 0) : now
      quiet.set(member, { shift, seen, since })
      return ok(now - since)
    }
    return ok(now - last.since)
  }

  /**
   * A running shift whose line was typed. A session that is gone or at its wall is started again and sent the line; a
   * shift with no output for the idle limit is closed as failed, and a turn that never ended takes its session with it.
   */
  async function watch(member: MemberName, running: RunningShift): Promise<Result<ShiftPass>> {
    const [live, events] = await Promise.all([liveTab(member), record()])
    if (!live.ok) return live
    if (!events.ok) return events
    if (!live.value || memberWall(events.value, member)) {
      const owed = { shift: running.shift, wakes: shiftWakes(events.value, member, running.shift) }
      pending.set(member, owed)
      return deliverOrFail(member, owed)
    }
    const began = typedHere.has(`${member}:${running.shift}`) ? undefined : running.at
    const quietMs = await quietFor(member, running.shift, began)
    if (!quietMs.ok) return quietMs
    if (quietMs.value < idleMs) return ok({ did: 'running', shift: running.shift })
    const silent = `Closed by the server: no closing line and no output for ${minutes} minutes`
    if (turnEnded(live.value.status)) return fail(member, running.shift, `${silent} (its last turn ended).`)
    const stopped = await stop(member, live.value.address)
    if (!stopped.ok) return stopped
    const closed = await deps.terminals.close(memberKey(member))
    if (!closed.ok) return closed
    const failed = await fail(member, running.shift, `${silent} (hung; its session was replaced).`)
    // The replacement is best effort: the next wake starts one if this does not.
    // A shift member needs none: nothing would be typed into it.
    if (failed.ok && !SHIFT_MEMBERS.has(member)) await session(member, { hung: true })
    return failed
  }

  /** Interrupts the session's turn; one that works on after the stop key is closed. */
  async function stop(member: MemberName, terminal: string): Promise<Result<void>> {
    const interrupted = await deps.terminals.interrupt(terminal)
    if (!interrupted.ok) return interrupted
    return interrupted.value === 'still_working' ? deps.terminals.close(memberKey(member)) : ok(undefined)
  }

  /** A paused member's running shift is interrupted and closed; nothing is started. */
  async function halt(member: MemberName, running: RunningShift, pause: Pause): Promise<Result<ShiftPass>> {
    const live = await liveTab(member)
    if (!live.ok) return live
    if (live.value) {
      const stopped = await stop(member, live.value.address)
      if (!stopped.ok) return stopped
    }
    return fail(member, running.shift, `Closed by the server: paused by ${pause.by} (${pause.reason}).`)
  }

  /**
   * Types `/clear` when the last closed shift left more context than the bound, before any next shift: null when there is
   * nothing to clear. A tab that takes no text and shows nothing for the idle limit is closed instead: a fresh one is empty.
   */
  async function clear(member: MemberName): Promise<Result<ShiftPass | null>> {
    const events = await record()
    if (!events.ok) return events
    const due = clearDue(events.value, member, deps.clearAboveTokensOf?.[member] ?? deps.clearAboveTokens)
    if (!due || memberWall(events.value, member)) return ok(null)
    const live = await liveTab(member)
    if (!live.ok) return live
    if (!live.value) return ok(null)
    const typed = await deps.terminals.type({
      terminal: live.value.address,
      text: '/clear',
      force: false,
      idle: true,
      holdMs: OWNER_DRAFT_HOLD_MS,
    })
    const uncertain = !typed.ok && typed.error.detail.startsWith('uncertain')
    if (!uncertain && (!typed.ok || typed.value === 'busy')) {
      const quietMs = await quietFor(member, `clear-${due.shift}`)
      if (!quietMs.ok) return quietMs
      const why = typed.ok ? 'the member is not at its prompt' : typed.error.detail
      if (quietMs.value < idleMs)
        return ok({ did: 'waiting', shift: null, why, ...(typed.ok ? {} : { failed: true as const }) })
      const closed = await deps.terminals.close(memberKey(member))
      return closed.ok ? ok(null) : closed
    }
    const written = await write({
      key: eventKey('cleared', member, due.shift),
      member,
      at: deps.clock.now(),
      kind: 'cleared',
      payload: due,
    })
    return written.ok ? ok({ did: 'cleared', shift: due.shift }) : written
  }

  /**
   * Closes a shift member's tab when nothing is due. A turn that still runs after the line (the answer, an explorer) ends
   * first, and a tab that holds typed text is the owner's until it is sent.
   */
  async function dismiss(member: MemberName): Promise<Result<ShiftPass>> {
    const idle = ok<ShiftPass>({ did: 'idle' })
    if (!SHIFT_MEMBERS.has(member)) return idle
    const live = await liveTab(member)
    if (!live.ok) return live
    if (!live.value || !turnEnded(live.value.status)) return idle
    const draft = await deps.terminals.holdsDraft(memberKey(member), { owner: true })
    if (!draft.ok) return draft
    if (draft.value) return idle
    const closed = await deps.terminals.close(memberKey(member))
    return closed.ok ? ok({ did: 'closed' }) : closed
  }

  /**
   * A shift whose line could not be typed is closed as failed by the same rule: no output in the tab for the idle limit (a
   * session stuck on a dialog, a put that keeps failing, no session at all). A member that works on is never closed.
   */
  async function deliverOrFail(member: MemberName, owed: Pending): Promise<Result<ShiftPass>> {
    const [live, events] = await Promise.all([liveTab(member), record()])
    if (!live.ok) return live
    if (!events.ok) return events
    const needsStart = !live.value || memberWall(events.value, member) !== null
    if (needsStart && restartsOf(events.value, member, owed.shift) >= MAX_RESTARTS)
      return fail(member, owed.shift, `Closed by the server: its session was started again ${MAX_RESTARTS} times.`)
    const delivered = await deliver(member, owed)
    if (!delivered.ok || delivered.value.did !== 'waiting') return delivered
    const quietMs = await quietFor(member, owed.shift)
    if (!quietMs.ok || quietMs.value < idleMs) return delivered
    return fail(
      member,
      owed.shift,
      `Closed by the server: its line was not typed and the tab showed no output for ${minutes} minutes (${delivered.value.why}).`,
    )
  }

  async function fail(member: MemberName, shift: string, line: string): Promise<Result<ShiftPass>> {
    const closed = await deps.log({
      member,
      shift,
      endState: 'failed',
      line: line.slice(0, 280),
      issues: [],
      byServer: true,
    })
    if (!closed.ok) return err(portError('refused', `the failed line was not written: ${JSON.stringify(closed.error)}`))
    quiet.delete(member)
    pending.delete(member)
    return ok({ did: 'failed', shift })
  }

  return {
    /**
     * One pass for one member: a paused one only has its running shift ended; a running shift is delivered or watched; else
     * a context past the bound is cleared; else, when a wake is due, the session is made ready, the shift opened with every
     * wake due, and its line typed. A member with no wake gets no tab, and a shift member's is closed (`dismiss`).
     */
    async pass(member: MemberName): Promise<Result<ShiftPass, PortError>> {
      await price(member)
      const events = await record()
      if (!events.ok) return events
      const paused = pausedBy(pauseState(events.value, deps.clock.now()), member)
      const running = await deps.wakes.running(member)
      if (!running.ok) return running
      if (paused) {
        if (running.value) return halt(member, running.value, paused)
        return dismiss(member)
      }
      if (running.value) {
        const owed = pending.get(member)
        if (owed?.shift === running.value.shift) return deliverOrFail(member, owed)
        return watch(member, running.value)
      }
      const due = await deps.wakes.next(member)
      if (!due.ok) return due
      // a tab that is about to be closed needs no clear
      if (!due.value && SHIFT_MEMBERS.has(member)) return dismiss(member)
      if (!due.value) {
        const cleared = await clear(member)
        if (!cleared.ok) return cleared
        return ok(cleared.value ?? { did: 'idle' })
      }
      // The session first: a shift is opened only once there is a tab to send it to. A session replaced here has no context
      // due (its tab_started resets it), so the clear after it is for a session that was kept.
      const stale = await staleSession(member)
      if (!stale.ok) return stale
      const terminal = await session(member, { stale: stale.value })
      if (!terminal.ok) return ok({ did: 'waiting', shift: null, why: terminal.error.detail, failed: true })
      const cleared = await clear(member)
      if (!cleared.ok) return cleared
      if (cleared.value) return ok(cleared.value)
      const opened = await deps.wakes.open(member)
      if (!opened.ok) return opened
      if (!opened.value) return ok({ did: 'idle' })
      const shift = { shift: opened.value.shift, wakes: opened.value.wakes }
      pending.set(member, shift)
      return deliverOrFail(member, shift)
    },
  }
}

export type TeamShifts = ReturnType<typeof teamShifts>
