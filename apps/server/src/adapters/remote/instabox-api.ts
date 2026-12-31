/**
 * The InstaBox API (https://instabox.sh/llms-full.txt), as far as a step host needs it. Reading a machine and its metrics
 * never wakes it; resuming and asking for a certificate are changes and carry an `Idempotency-Key`.
 */
import * as z from 'zod'
import type { RentedMachine, RentedSample } from '../../domains/capacity/rented.ts'
import { err, ok, portError, type Result } from '../../kernel/result.ts'

const BASE = 'https://api.instabox.sh/v1'
const TIMEOUT_MS = 15_000
/** A certificate's longest life. */
const CERT_TTL_SECONDS = 86_400

const Machine = z.object({
  id: z.string(),
  name: z.string(),
  state: z.string(),
  autoSuspendedAt: z.string().nullish(),
  cooldownUntil: z.string().nullish(),
  runStartedAt: z.string().nullish(),
  maxRunMinutes: z.number().nullish(),
  spec: z.object({ vcpus: z.number(), memMiB: z.number(), persistentDiskGiB: z.number() }),
})
const Machines = z.object({ machines: z.array(Machine) })
const Sample = z.object({
  timestamp: z.string(),
  cpuUsedPct: z.number(),
  cpuCount: z.number(),
  memUsed: z.number(),
  memTotal: z.number(),
  diskTotal: z.number(),
  diskUsed: z.number().optional(),
})
const Metrics = z.object({ metrics: z.array(Sample) })
const Connection = z.object({
  certificate: z.string().regex(/^ssh-[a-z0-9@.-]+ [A-Za-z0-9+/=]+( .*)?$/),
  expiresAt: z.string(),
  host: z.string().regex(/^[a-z0-9.-]{1,200}$/),
  port: z.number().int().min(1).max(65_535),
  username: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/),
  hostTrust: z.object({ publicKey: z.string().regex(/^ssh-[a-z0-9-]+ [A-Za-z0-9+/=]+$/) }),
})

export type RentedConnection = z.infer<typeof Connection>

export interface InstaboxApi {
  /** the machine of this name; null: there is none */
  find(name: string): Promise<Result<RentedMachine | null>>
  samples(id: string, since: Date): Promise<Result<RentedSample[]>>
  resume(id: string): Promise<Result<void>>
  connect(id: string, publicKey: string): Promise<Result<RentedConnection>>
  /** the first machine of the account; only the setup script makes one */
  create(name: string, templateId: string): Promise<Result<void>>
  any(): Promise<Result<boolean>>
}

const date = (value: string | null | undefined): Date | null => (value ? new Date(value) : null)

export function instaboxApi(input: { key: string; fetch?: typeof fetch; uuid?: () => string }): InstaboxApi {
  const request = input.fetch ?? fetch
  const uuid = input.uuid ?? (() => crypto.randomUUID())
  const call = async <S extends z.ZodType>(
    method: 'GET' | 'POST',
    path: string,
    schema: S,
    body?: unknown,
  ): Promise<Result<z.infer<S>>> => {
    const where = `InstaBox ${method} ${path.replace(/\/m_[A-Za-z0-9]+/, '/<machine>')}`
    try {
      const response = await request(`${BASE}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${input.key}`,
          ...(method === 'POST' ? { 'Idempotency-Key': uuid() } : {}),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      })
      if (!response.ok) return err(portError('refused', `${where} answered ${response.status}`))
      const parsed = schema.safeParse(await response.json())
      return parsed.success
        ? ok(parsed.data)
        : err(portError('unreadable', `${where} answered in a shape it does not have`))
    } catch (error: unknown) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError'
      return err(
        portError(timedOut ? 'timeout' : 'gone', `${where} failed: ${error instanceof Error ? error.name : 'unknown'}`),
      )
    }
  }
  const listed = () => call('GET', '/machines', Machines)
  return {
    async find(name) {
      const found = await listed()
      if (!found.ok) return found
      const machine = found.value.machines.find((m) => m.name === name)
      if (!machine) return ok(null)
      return ok({
        id: machine.id,
        state: machine.state,
        pausedItself: !!machine.autoSuspendedAt,
        cooldownUntil: date(machine.cooldownUntil),
        runStartedAt: date(machine.runStartedAt),
        maxRunMinutes: machine.maxRunMinutes ?? null,
        vcpus: machine.spec.vcpus,
        memMib: machine.spec.memMiB,
        dataGib: machine.spec.persistentDiskGiB,
      })
    },
    async samples(id, since) {
      const query = new URLSearchParams({ since: since.toISOString() })
      const found = await call('GET', `/machines/${id}/metrics?${query.toString()}`, Metrics)
      if (!found.ok) return found
      return ok(
        found.value.metrics.map((s) => ({
          at: new Date(s.timestamp),
          cpuUsedPct: s.cpuUsedPct,
          cpuCount: s.cpuCount,
          memUsedBytes: s.memUsed,
          memTotalBytes: s.memTotal,
          dataSizeBytes: s.diskTotal,
          ...(s.diskUsed === undefined ? {} : { dataUsedBytes: s.diskUsed }),
        })),
      )
    },
    async resume(id) {
      const done = await call('POST', `/machines/${id}/resume`, z.unknown())
      return done.ok ? ok(undefined) : done
    },
    connect: (id, publicKey) =>
      call('POST', `/machines/${id}/connections`, Connection, { publicKey, ttlSeconds: CERT_TTL_SECONDS }),
    async create(name, templateId) {
      const done = await call('POST', '/machines', z.unknown(), { name, templateId })
      return done.ok ? ok(undefined) : done
    },
    async any() {
      const found = await listed()
      return found.ok ? ok(found.value.machines.length > 0) : found
    },
  }
}
