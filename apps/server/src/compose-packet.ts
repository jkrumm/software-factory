import {
  BASALT_PACKET_TOKEN_CAP,
  dayWords,
  PacketModel,
  PACKET_TOKEN_CAP,
  THROUGHPUT_PACKET_TOKEN_CAP,
} from '@software-factory/contract'
import type { SQL } from 'bun'
import { driftRunAt } from './adapters/postgres/basalt-store.ts'
import { basaltPacketFacts, LIBRARIES, libraryProject, MAINTAINER, type UnreleasedSource } from './app/basalt-packet.ts'
import type { CapacityState } from './app/capacity-view.ts'
import { packetTeamFacts } from './app/team-packet.ts'
import { cureLines, openCures } from './app/next-cure.ts'
import { CI_REPAIR_HOLD_MS } from './kernel/ci-target.ts'
import { readWaitingRepairs } from './read/team-wake-facts.ts'
import { MEMBER_TABS, type ShiftPacket } from './app/team-shifts.ts'
import { groupKeyOf } from './domains/errands/match.ts'
import { MEMBER_NAMES, type MemberName } from './kernel/events.ts'
import { err, ok, portError, type Result } from './kernel/result.ts'
import type { QueueReasons } from './read/flow.ts'
import type { PacketTeamFacts } from './read/packet-team.ts'
import type { StepHostReading } from './read/machines.ts'
import { readBasaltMaintainerPacket, type Unreleased } from './read/packet-basalt-maintainer.ts'
import { type PacketCapacity, readQueueManagerPacket } from './read/packet-queue-manager.ts'
import { readThroughputManagerPacket } from './read/packet-throughput-manager.ts'
import { finders } from './app/loops/finders.ts'
import type { LandingInput } from './read/landing-figures.ts'
import { loopReads } from './read/loops.ts'
import { renderPacket } from './read/packet.ts'
import type { PulseHost, SlotsReading } from './read/pulse.ts'
import type { SeatTable } from './read/seats.ts'
import { readTeamFacts } from './read/team.ts'
import { loadOpenProjects } from './read/work.ts'
import { DEFAULT_PRODUCTS_FILE } from './api/read-roadmap.ts'
import { readProductsFile } from './read/roadmap.ts'

/**
 * A team member's packet, composed for `GET /v1/packet/:member` and for the shift runner: the team record folded by
 * `app/team-packet.ts`, the sections read by `read/`. No model is called and nothing is written.
 */

export interface PacketDeps {
  sql: SQL
  now: () => Date
  /** shifts a member may begin in a day (`config/team.json`) */
  cap: number
  /** `config/team.json` `weeklyBudgetUsd` */
  weeklyBudgetUsd?: Partial<Record<MemberName, number>>
  /** `config/team.json` `dailyBudgetUsd` */
  dailyBudgetUsd?: Partial<Record<MemberName, number>>
  queueReasons?: () => Promise<QueueReasons | null>
  machine?: () => Promise<PulseHost | null>
  slots?: () => Promise<SlotsReading | null>
  capacity?: () => Promise<CapacityState | null>
  stepHostReadings?: () => Promise<readonly StepHostReading[]>
  miniSlots?: number
  longWaitMs?: number
  seatTable?: SeatTable
  epoch?: Date | null
  /** this server's own releases, which the landing rules count from its deploy log */
  self?: LandingInput['self']
  /** git in the libraries' repos, for the asks closed and not released; absent: the packet leaves them out */
  unreleased?: UnreleasedSource['unreleased']
}

const THROUGHPUT: MemberName = 'throughput-manager'

type TeamRecord = Awaited<ReturnType<typeof readTeamFacts>>

export type PacketError = { kind: 'no_packet' | 'invalid_since'; detail: string }

export type PacketRead = (input: {
  member: string
  since?: string | undefined
  shift?: Parameters<ShiftPacket>[0]
}) => Promise<Result<PacketModel, PacketError>>

const isMember = (name: string): name is MemberName => (MEMBER_NAMES as readonly string[]).includes(name)

function capacityOf(state: CapacityState): PacketCapacity {
  const { states } = state
  const drains = [
    ...(states.global === 'drain' ? [null] : []),
    ...[...states.projects].filter(([, value]) => value === 'drain').map(([project]) => project),
  ]
  return {
    leads: state.claims.length,
    accounts: state.accounts
      .map((account) => ({
        account: account.reading.account,
        open: account.open,
        why: account.why,
        leads: account.leads,
      }))
      .sort((a, b) => a.account.localeCompare(b.account)),
    drains: drains
      .sort((a, b) => (a ?? '').localeCompare(b ?? ''))
      .map((project) => {
        const set = states.switches.get(project ?? '')
        return {
          project,
          by: set?.setBy ?? null,
          since: set?.setAt ?? null,
          until: set?.until ?? null,
          reason: set?.reason ?? null,
        }
      }),
  }
}

/** The finders muted now, each with its end, for the Throughput Manager's landing rules. */
async function mutedFinders(sql: SQL, now: Date): Promise<string[]> {
  const model = await finders(loopReads(sql), now, { cost: async () => null })
  return model.finders
    .filter((one) => one.status === 'muted')
    .map((one) => `${one.loop} ${one.finder} until ${one.mutedUntil ? dayWords(one.mutedUntil) : 'open'}`)
}

export function packetReader(deps: PacketDeps): PacketRead {
  /** The Queue Manager's thirteen sections, which also read what the running process holds. */
  async function queueManager(now: Date, record: TeamRecord, team: PacketTeamFacts, queue: QueueReasons | null) {
    const [host, slots, capacity, stepHosts] = await Promise.all([
      deps.machine?.().catch(() => null),
      deps.slots?.().catch(() => null),
      deps.capacity?.().catch(() => null),
      deps.stepHostReadings?.().catch(() => []),
    ])
    return readQueueManagerPacket(deps.sql, {
      now,
      team,
      groupKeyOf,
      staleWaits: record.stale,
      facts: {
        queue,
        host: host ?? null,
        slots: slots ?? null,
        capacity: capacity ? capacityOf(capacity) : null,
        stepHosts: stepHosts ?? [],
        miniSlots: deps.miniSlots ?? null,
      },
      longWaitMs: deps.longWaitMs,
      seatTable: deps.seatTable,
      epoch: deps.epoch,
      productsFile: await readProductsFile(DEFAULT_PRODUCTS_FILE),
    })
  }

  /** Per library whose publishing repo is a project, its commits past the release tag (null: unread). One at a time: two share a repo. */
  async function unreleasedCommits(): Promise<ReadonlyMap<string, Unreleased>> {
    const found = new Map<string, Unreleased>()
    if (!deps.unreleased) return found
    const projects = await loadOpenProjects(deps.sql)
    for (const library of LIBRARIES) {
      const project = projects.find((p) => p.name === libraryProject(library))
      if (!project) continue
      const read = await deps.unreleased(project.repo, library)
      found.set(library, { project: project.name, past: read.ok ? read.value : null })
    }
    return found
  }

  return async ({ member, since, shift }) => {
    if (!isMember(member))
      return err({ kind: 'no_packet', detail: `no packet for ${member}: ${MEMBER_NAMES.join(', ')} have one` })
    const now = deps.now()
    // the Throughput Manager reads stored rows only: the running process is not asked
    const queue = member === THROUGHPUT ? null : ((await deps.queueReasons?.().catch(() => null)) ?? null)
    const record = await readTeamFacts(deps.sql, { now, queue, redact: true })
    const week = record.spend?.[member].week
    const of = deps.weeklyBudgetUsd?.[member]
    const today = record.spend?.[member].today
    const allowance = deps.dailyBudgetUsd?.[member]
    const team = packetTeamFacts({
      budget: week === undefined || of === undefined ? null : { week, of },
      day: today === undefined || allowance === undefined ? null : { today, of: allowance },
      events: record.events,
      writes: record.writes,
      member,
      now,
      cap: deps.cap,
      ...(shift ? { shift } : {}),
      ...(since === undefined ? {} : { since }),
    })
    if (!team.ok) return err({ kind: 'invalid_since', detail: team.error })
    const [cap, sections] =
      member === MAINTAINER
        ? [
            BASALT_PACKET_TOKEN_CAP,
            await readBasaltMaintainerPacket(deps.sql, {
              now,
              team: team.value,
              drift: basaltPacketFacts(record.drift, await driftRunAt(deps.sql, team.value.since), now),
              libraries: LIBRARIES,
              unreleased: await unreleasedCommits(),
              seatTable: deps.seatTable,
              epoch: deps.epoch,
            }),
          ]
        : member === THROUGHPUT
          ? [
              THROUGHPUT_PACKET_TOKEN_CAP,
              await readThroughputManagerPacket(deps.sql, {
                now,
                team: team.value,
                cures: () => cureLines(deps.sql, now),
                ciCures: async () => [
                  ...(await openCures(deps.sql, now)),
                  ...(await readWaitingRepairs(deps.sql, now, CI_REPAIR_HOLD_MS)),
                ],
                muted: () => mutedFinders(deps.sql, now),
                self: deps.self,
              }),
            ]
          : [PACKET_TOKEN_CAP, await queueManager(now, record, team.value, queue)]
    const rendered = renderPacket({
      head: `# ${MEMBER_TABS[member]} packet: shift ${team.value.shift}\n\nAs of ${now.toISOString()}, since ${team.value.since.toISOString()}. Facts only.`,
      cap,
      sections,
    })
    return ok(
      PacketModel.parse({
        at: now.toISOString(),
        member,
        shift: team.value.shift,
        since: team.value.since.toISOString(),
        cap,
        ...rendered,
      }),
    )
  }
}

/** The shift runner's packet. */
export function shiftPacket(read: PacketRead): ShiftPacket {
  return async (shift) => {
    try {
      const packet = await read({ member: shift.member, shift })
      return packet.ok ? ok(packet.value.text) : err(portError('refused', packet.error.detail))
    } catch (error) {
      return err(portError('refused', error instanceof Error ? error.message : String(error)))
    }
  }
}
