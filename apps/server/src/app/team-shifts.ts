import type { Effort, Tier } from '@software-factory/contract'
import type { TerminalInfo, Terminals } from '../domains/leads/ports.ts'
import type { RunningShift, Wake } from '../domains/team/wakes.ts'
import type { Clock } from '../kernel/clock.ts'
import type { MemberName } from '../kernel/events.ts'
import { err, ok, portError, type PortError, type Result } from '../kernel/result.ts'
import type { TeamWakes } from './team-wakes.ts'
import type { TeamUses } from './team.ts'

/**
 * A team member's shifts (row tm-member-runtime). A member is one Claude Code session in its own tab of the factory's space,
 * started on its first wake and never before: its charter is the system prompt, the edit tools are refused by Claude Code,
 * and it calls the API with its own derived token. A shift is one message typed into it, "Shift N. Wake: <reasons>.
 * Packet: <path>.", the packet a file put beside the tab; the member ends it with `factory team log`. A shift whose last
 * turn ended without that line is closed as failed once the tab has shown no output for the idle limit: an idle watchdog,
 * never a turn or a wall-clock cap. A lost session is never resumed: the next shift starts it fresh, and the record is its
 * memory. No model is called here.
 */

/** The tab each member gets in the factory's space. */
const MEMBER_TABS: Readonly<Record<MemberName, string>> = {
  'queue-manager': 'Queue Manager',
  'basalt-maintainer': 'Basalt Maintainer',
}

/** What a member may not do with Claude Code's own tools: it reads and calls `factory`, it never edits a file. */
const MEMBER_DISALLOWED_TOOLS = ['Edit', 'Write', 'NotebookEdit'] as const

/** The terminal key of a member's tab: its label `factory.key` and its `FACTORY_SESSION`. */
const memberKey = (member: MemberName): string => `team-${member}`
/** The role row a member runs on (`config/roles.json`), and its usage lane is its key. */
const memberRole = (member: MemberName): string => `member-${member}`
/** The member's charter in the factory's checkout. */
const charterPath = (home: string, member: MemberName): string => `${home}/team/${member}.md`

/** No output this long after a shift's last turn closes the shift as failed. */
const MEMBER_IDLE_MS = 20 * 60_000
/** How long the core may hold a shift's line for the owner's draft in the tab (its `draft_wait` is 60 s), and its quiet pause. */
const OWNER_DRAFT_HOLD_MS = 75_000

export interface TeamShiftDeps {
  clock: Clock
  wakes: Pick<TeamWakes, 'next' | 'open' | 'running'>
  /** `team log`: the watchdog closes a silent shift with it */
  log: TeamUses['log']
  terminals: Pick<Terminals, 'find' | 'start' | 'type' | 'put' | 'nameTab'>
  /** a row of the role table (`member-<name>`) */
  role(name: string): Promise<Result<{ tier: Tier; effort: Effort; program?: string }>>
  /** the factory's main checkout: the tab's folder and space, and where the charters are */
  home(): Promise<Result<string>>
  /** the account a fresh session starts on; null when none is open */
  account(): Promise<Result<string | null>>
  /** the member's derived token (`kernel/member-token.ts`) */
  token(member: MemberName): string
  /** the shift's packet (row tm-packet-qm); absent: the wake section alone (`wakePacket`) */
  packet?(input: { member: MemberName; shift: string; wakes: readonly Wake[] }): Promise<Result<string>>
  /** `MEMBER_IDLE_MS` unless a test says otherwise */
  idleMs?: number
}

export type ShiftPass =
  /** no wake is due and no shift runs: nothing was started or typed */
  | { did: 'idle' }
  /** the shift's line was typed into the tab */
  | { did: 'sent'; shift: string; terminal: string }
  /** the shift is open and its line not yet typed (no session, no account, the agent busy): the next pass tries again */
  | { did: 'waiting'; shift: string | null; why: string }
  /** the shift runs and the tab shows output, or not for long enough */
  | { did: 'running'; shift: string }
  /** the watchdog closed the shift as failed */
  | { did: 'failed'; shift: string }

/** The packet before row tm-packet-qm: the shift's wakes, as facts. */
export function wakePacket(input: { member: MemberName; shift: string; wakes: readonly Wake[] }): string {
  const lines = input.wakes.map((wake) => `- ${wake.reason} (\`${wake.key}\`, ${wake.kind} ${wake.at.toISOString()})`)
  return [`# Shift ${input.shift} of ${input.member}`, '', '## Wake', '', ...lines, ''].join('\n')
}

/** The one message of a shift. */
export const shiftLine = (shift: string, wakes: readonly Wake[], packet: string): string =>
  `Shift ${shift}. Wake: ${wakes.map((wake) => wake.reason).join('; ')}. Packet: ${packet}.`

interface Pending {
  shift: string
  wakes: readonly Wake[]
}

interface Quiet {
  shift: string
  /** what the tab showed: its terminal, turn and status; a change is output */
  seen: string
  since: number
}

/**
 * The shift runner. Its memory (the line not yet typed, the tab's last change) is this process's: after a restart a shift
 * whose line was never typed shows no output and is closed by the watchdog, and its wakes are the record's.
 */
export function teamShifts(deps: TeamShiftDeps) {
  const idleMs = deps.idleMs ?? MEMBER_IDLE_MS
  const pending = new Map<MemberName, Pending>()
  const quiet = new Map<MemberName, Quiet>()

  /** The member's live session, else a fresh one: never a resume. */
  async function session(member: MemberName): Promise<Result<TerminalInfo>> {
    const key = memberKey(member)
    const found = await deps.terminals.find(key)
    if (!found.ok) return found
    const live = found.value.find((terminal) => terminal.live && terminal.agent)
    if (live) return ok(live)
    const [home, role, account] = await Promise.all([deps.home(), deps.role(memberRole(member)), deps.account()])
    if (!home.ok) return home
    if (!role.ok) return role
    if (!account.ok) return account
    if (account.value === null) return err(portError('refused', 'no account is open for a fresh session'))
    const started = await deps.terminals.start({
      key,
      cwd: home.value,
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
    if (started.ok && started.value.tab)
      await deps.terminals.nameTab({ tab: started.value.tab, name: MEMBER_TABS[member] })
    return started
  }

  /** Puts the packet beside the tab and types the line; a busy agent or a missing session leaves it for the next pass. */
  async function deliver(member: MemberName, shift: Pending): Promise<Result<ShiftPass>> {
    const waiting = (why: string) => ok<ShiftPass>({ did: 'waiting', shift: shift.shift, why })
    const terminal = await session(member)
    if (!terminal.ok) return waiting(terminal.error.detail)
    const text = deps.packet
      ? await deps.packet({ member, shift: shift.shift, wakes: shift.wakes })
      : ok(wakePacket({ member, ...shift }))
    if (!text.ok) return waiting(`the packet: ${text.error.detail}`)
    const address = terminal.value.address
    const path = await deps.terminals.put({ terminal: address, name: `shift-${shift.shift}.md`, text: text.value })
    if (!path.ok) return waiting(`the packet could not be put beside the tab: ${path.error.detail}`)
    const typed = await deps.terminals.type({
      terminal: address,
      text: shiftLine(shift.shift, shift.wakes, path.value),
      force: false,
      idle: true,
      holdMs: OWNER_DRAFT_HOLD_MS,
    })
    // An uncertain send may have reached the member: it is not typed twice, and the watchdog ends a shift that never began.
    const uncertain = !typed.ok && typed.error.detail.startsWith('uncertain')
    if (!typed.ok && !uncertain) return waiting(typed.error.detail)
    if (typed.ok && typed.value === 'busy') return waiting('the member is not at its prompt')
    pending.delete(member)
    quiet.delete(member)
    return ok({ did: 'sent', shift: shift.shift, terminal: address })
  }

  /**
   * How long the member's tab has shown no output during `shift`: its terminal, turn and status unchanged and not working.
   * A change, or a working agent, starts the count again; a missing session is one unchanging state.
   */
  async function quietFor(member: MemberName, shift: string): Promise<Result<{ ms: number; live: boolean }>> {
    const found = await deps.terminals.find(memberKey(member))
    if (!found.ok) return found
    const live = found.value.find((terminal) => terminal.live && terminal.agent)
    const seen = live ? `${live.address}:${live.turn}:${live.status ?? 'none'}` : 'no session'
    const now = deps.clock.now().getTime()
    const last = quiet.get(member)
    if (!last || last.shift !== shift || last.seen !== seen || live?.status === 'working') {
      quiet.set(member, { shift, seen, since: now })
      return ok({ ms: 0, live: live !== undefined })
    }
    return ok({ ms: now - last.since, live: live !== undefined })
  }

  /** A shift whose tab showed nothing for the idle limit since its last turn ended is closed as failed. */
  async function watch(member: MemberName, running: RunningShift): Promise<Result<ShiftPass>> {
    const quietMs = await quietFor(member, running.shift)
    if (!quietMs.ok) return quietMs
    if (quietMs.value.ms < idleMs) return ok({ did: 'running', shift: running.shift })
    const minutes = Math.round(idleMs / 60_000)
    return fail(
      member,
      running.shift,
      `Closed by the server: no closing line and no output for ${minutes} minutes (${quietMs.value.live ? 'its last turn ended' : 'no session'}).`,
    )
  }

  /**
   * A shift whose line could not be typed is closed as failed by the same rule: no output in the tab for the idle limit (a
   * session stuck on a dialog, a put that keeps failing, no session at all). A member that works on is never closed.
   */
  async function deliverOrFail(member: MemberName, owed: Pending): Promise<Result<ShiftPass>> {
    const delivered = await deliver(member, owed)
    if (!delivered.ok || delivered.value.did !== 'waiting') return delivered
    const quietMs = await quietFor(member, owed.shift)
    if (!quietMs.ok || quietMs.value.ms < idleMs) return delivered
    const minutes = Math.round(idleMs / 60_000)
    return fail(
      member,
      owed.shift,
      `Closed by the server: its line was not typed and the tab showed no output for ${minutes} minutes (${delivered.value.why}).`.slice(
        0,
        280,
      ),
    )
  }

  async function fail(member: MemberName, shift: string, line: string): Promise<Result<ShiftPass>> {
    const closed = await deps.log({ member, shift, endState: 'failed', line, issues: [] })
    if (!closed.ok) return err(portError('refused', `the failed line was not written: ${JSON.stringify(closed.error)}`))
    quiet.delete(member)
    pending.delete(member)
    return ok({ did: 'failed', shift })
  }

  return {
    /**
     * One pass for one member: a running shift is delivered or watched; else, when a wake is due, the session is made
     * ready, the shift opened with every wake due, and its line typed. A member with no wake gets no tab.
     */
    async pass(member: MemberName): Promise<Result<ShiftPass, PortError>> {
      const running = await deps.wakes.running(member)
      if (!running.ok) return running
      if (running.value) {
        const owed = pending.get(member)
        if (owed?.shift === running.value.shift) return deliverOrFail(member, owed)
        return watch(member, running.value)
      }
      const due = await deps.wakes.next(member)
      if (!due.ok) return due
      if (!due.value) return ok({ did: 'idle' })
      // The session first: a shift is opened only once there is a tab to send it to.
      const terminal = await session(member)
      if (!terminal.ok) return ok({ did: 'waiting', shift: null, why: terminal.error.detail })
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
