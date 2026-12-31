import { availableParallelism, homedir } from 'node:os'
import { join } from 'node:path'
import { DEPLOY_LOCK_HOME_DIR, RoleName, STEP_PLATFORMS } from '@software-factory/contract'
import * as z from 'zod'
import { LEAD_PACE_STARTS } from '../domains/capacity/admission.ts'
import { parseEnv, type Environment } from '../kernel/env.ts'
import { DEFAULT_CI_CAP_JOBS } from '../kernel/hosted-ci.ts'
import {
  EVERY_OWN_PROJECT,
  DEFAULT_SILENCE_MINUTES,
  DEFAULT_SLOWDOWN,
  RESERVED_HOST_NAMES,
  type StepHostConfig,
} from '../kernel/step-hosts.ts'
import {
  DEFAULT_LOAD_PER_CORE,
  loadCeilingOf,
  DEFAULT_SWAP_CEILING_PCT,
  DEFAULT_SWAPOUT_CEILING_MB,
  MIN_RATE_WINDOW_MS,
  type MemoryCeilings,
} from '../domains/capacity/host.ts'
import { DEFAULT_TENANT_BUDGET_MIB, DEFAULT_TENANT_PROJECT } from '../kernel/throughput-limits.ts'

const whole = (min: number, max: number) => z.coerce.number().int().min(min).max(max)

const Env = z.object({
  /** the load ceiling in multiples of the host's cores */
  FACTORY_LOAD_PER_CORE: whole(1, 1000).optional(),
  /** lead starts, new and woken, in any two minutes; 0 turns the pace off (a seeded world starts its leads at once) */
  FACTORY_LEAD_PACE: whole(0, 64).optional(),
  /** the base count of test slots the host runs at once */
  FACTORY_SLOTS: whole(1, 64).optional(),
  /** the most steps that may leave the mini which it runs at once while a step host serves; unset: no limit */
  FACTORY_SLOTS_MAX: whole(1, 64).optional(),
  /** the hosted CI jobs at once the GitHub account's plan allows; GitHub's API does not say it */
  FACTORY_CI_CAP_JOBS: whole(1, 1000).optional(),
  /** the step hosts as a one-line JSON list of {name, target, platform? (one or a list, preferred first), slowdown?, projects, docker?, kind?, leads?: {atMost, projects, accounts, seats?, silenceMinutes?}}, where `projects` `["*"]` is every followed project but a work one; unset: every step runs on the mini */
  FACTORY_STEP_HOSTS: z.string().optional(),
  /** the InstaBox API key of the `rented` step host (`.env.server.tpl`); unset: that host serves nothing */
  FACTORY_INSTABOX_KEY: z.string().optional(),
  /** the projects whose steps off the mini run in the worktree's warm box, space- or comma-separated, or `*` for every followed project but a work one (as `FACTORY_STEP_HOSTS`); unset: none */
  FACTORY_STEP_BOX_PROJECTS: z.string().optional(),
  /** the directory of host-local project files (`<repo-name>.yaml`), read for a repo whose default branch has no project.yaml; default `$HOME/.config/software-factory/projects` */
  FACTORY_PROJECTS_DIR: z.string().min(1).optional(),
  /** the host tools the host loop, the reaper and the capacity reads run (a scenario points them at fakes) */
  FACTORY_SYSCTL_BIN: z.string().min(1).optional(),
  /** the lsof binary the host probe calls */
  FACTORY_LSOF_BIN: z.string().min(1).optional(),
  /** the directory of the deploy and merge locks and of the merge line the idle clock reads; default `$HOME/.local/state/factory/deploy-locks` */
  FACTORY_DEPLOY_LOCK_DIR: z.string().min(1).optional(),
  /** the ps binary the host probe calls */
  FACTORY_PS_BIN: z.string().min(1).optional(),
  /** how long the host's one `ps` is shared between its readers, in ms; 0 reads it fresh (the scenarios) */
  FACTORY_PS_CACHE_MS: z.coerce.number().int().min(0).optional(),
  /** the top binary the host probe calls */
  FACTORY_TOP_BIN: z.string().min(1).optional(),
  /** the vm_stat binary the host probe calls */
  FACTORY_VM_STAT_BIN: z.string().min(1).optional(),
  /** the launchctl binary the host probe calls */
  FACTORY_LAUNCHCTL_BIN: z.string().min(1).optional(),
  /** the volume whose use is the host's swap */
  FACTORY_VM_VOLUME: z.string().min(1).optional(),
  /** a swapout rate is the delta between two readings; readings closer than this return the last one */
  FACTORY_MEMORY_SAMPLE_MS: whole(0, 3_600_000).optional(),
  /** the admission's swapout rate is taken against a reading at least this old, 60 s unless set, so a short burst is not scaled up past the ceiling (0: the last reading) */
  FACTORY_MEMORY_RATE_WINDOW_MS: whole(0, 3_600_000).optional(),
})

export interface PlanningSettings {
  repoRoots: string[]
  /** where a host-local project file lives: `<dir>/<repo-name>.yaml`; null: none is read */
  projectsDir: string | null
  repoAllow: string[]
  gitTimeoutMs: number
  sysctlBin: string
  lsofBin: string
  /** the directory of the deploy and merge locks and of the merge line */
  deployLockDir: string
  psBin: string
  /** how long the host's one `ps` is shared between its readers, in ms; 0: each reader reads it fresh (the scenarios) */
  psCacheMs: number
  topBin: string
  vmStatBin: string | undefined
  launchctlBin: string
  vmVolume: string
  memorySampleMs: number
  /** the swapout rate of the admission's reader counts from a reading at least this old; 0: from the last reading */
  memoryRateWindowMs: number
  loadPerCore: number
  /** the host's cores: the load ceiling is a multiple of them, and the slot aim adds no slot above twice them in load */
  cores: number
  memoryCeilings: MemoryCeilings
  leadPace: number
  slots: number
  slotsMax?: number | undefined
  slotPassMs: number
  /** the hosts that run steps off the mini, with the projects admitted to each; empty: every step runs on the mini */
  stepHosts: readonly StepHostConfig[]
  /** `FACTORY_INSTABOX_KEY`; null: unset */
  instaboxKey: string | null
  /** where the rented host's ssh access is written, under `.ssh` */
  home: string
  /** the hosted CI jobs at once the account allows (`FACTORY_CI_CAP_JOBS`) */
  ciCapJobs: number
  /** `FACTORY_STEP_BOX_PROJECTS`: their grants off the mini say `box` */
  stepBoxProjects: readonly string[]
  /** the tenant class's budget (launchd jobs and VMs), MiB; over it, the daily ranking files a finding */
  tenantBudgetMib: number
  /** where tenant findings are filed: a tenant is a job or VM no project's lead can shrink */
  tenantProject: string
}

const SSH_TARGET = /^[A-Za-z0-9][A-Za-z0-9@._-]{0,99}$/

const Platform = z.enum(STEP_PLATFORMS)

const Leads = z.strictObject({
  atMost: z.number().int().min(0).max(64),
  projects: z.array(z.string().min(1)),
  accounts: z.array(z.string().min(1)),
  seats: z.array(RoleName).optional(),
  silenceMinutes: z.number().int().min(1).max(1440).default(DEFAULT_SILENCE_MINUTES),
})

const StepHosts = z
  .array(
    z.strictObject({
      name: z
        .string()
        .regex(/^[a-z][a-z0-9-]{0,31}$/, 'lower-case letters, digits and dashes')
        .refine((name) => !RESERVED_HOST_NAMES.includes(name), 'a reserved name'),
      target: z.string().regex(SSH_TARGET, 'an ssh host alias or user@host'),
      platform: z.union([Platform, z.array(Platform).min(1).max(STEP_PLATFORMS.length)]).optional(),
      slowdown: z.number().positive().max(100).optional(),
      projects: z.array(z.string().min(1)),
      docker: z
        .string()
        .regex(/^(unix|tcp|ssh):\/\/[A-Za-z0-9@._:/-]{1,280}$/, 'a unix://, tcp:// or ssh:// docker endpoint')
        .optional(),
      kind: z.enum(['server', 'runner-mode', 'rented']).optional(),
      leads: Leads.optional(),
    }),
  )
  .max(16)
  .refine(
    (hosts) => hosts.every((h) => h.kind !== 'rented' || (h.leads === undefined && h.docker === undefined)),
    'a rented host takes no lead and no docker endpoint',
  )
  // a third party's machine gets the repos the owner named, never every one followed
  .refine(
    (hosts) => hosts.every((h) => h.kind !== 'rented' || !h.projects.includes(EVERY_OWN_PROJECT)),
    'a rented host names its projects one by one',
  )
  .refine((hosts) => hosts.filter((h) => h.kind === 'rented').length <= 1, 'one rented host: there is one machine')
  .refine((hosts) => new Set(hosts.map((h) => h.name)).size === hosts.length, 'two hosts of one name')
  // slot numbers, project copies and the removal of orphaned containers are per name: one docker takes one name
  .refine(
    (hosts) => new Set(hosts.map((h) => `${h.target} ${h.docker ?? ''}`)).size === hosts.length,
    'two hosts of one target and docker endpoint',
  )

/** The step hosts of `FACTORY_STEP_HOSTS`; unset or empty: none. A list the server cannot read refuses the start. */
function stepHostsOf(e: z.infer<typeof Env>): StepHostConfig[] {
  if (e.FACTORY_STEP_HOSTS === undefined || e.FACTORY_STEP_HOSTS.trim() === '') return []
  let json: unknown
  try {
    json = JSON.parse(e.FACTORY_STEP_HOSTS)
  } catch {
    throw new Error('FACTORY_STEP_HOSTS is not JSON')
  }
  const parsed = StepHosts.safeParse(json)
  if (!parsed.success)
    throw new Error(
      `FACTORY_STEP_HOSTS: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'list'}: ${i.message}`).join('; ')}`,
    )
  return parsed.data.map((host) => ({
    name: host.name,
    target: host.target,
    platforms: host.platform === undefined ? [] : [host.platform].flat(),
    slowdown: host.slowdown ?? DEFAULT_SLOWDOWN,
    projects: host.projects,
    docker: host.docker ?? null,
    kind: host.kind ?? 'server',
    leads: host.leads ? { ...host.leads, seats: host.leads.seats ?? null } : null,
  }))
}

/** `FACTORY_PROJECTS_DIR`, else `$HOME/.config/software-factory/projects`; throws on a relative path, null with neither set. */
function projectsDirOf(setting: string | undefined, home: string | undefined): string | null {
  if (setting !== undefined) {
    if (!setting.startsWith('/')) throw new Error(`FACTORY_PROJECTS_DIR must be an absolute path, got: ${setting}`)
    return setting
  }
  return home?.startsWith('/') ? `${home}/.config/software-factory/projects` : null
}

/**
 * The planning and capacity settings from the environment; throws one message naming every bad key. The repo roots and
 * the allowed repos are the leads' settings (`FACTORY_REPO_ROOTS`, `FACTORY_REPO_ALLOW`): this loader reads neither.
 */
export function planningSettings(
  env: Environment,
  options: { repoRoots?: readonly string[]; repoAllow?: readonly string[]; cores?: number } = {},
): PlanningSettings {
  const e = parseEnv(Env, env)
  return {
    repoRoots: [...(options.repoRoots ?? [])],
    repoAllow: [...(options.repoAllow ?? [])],
    projectsDir: projectsDirOf(e.FACTORY_PROJECTS_DIR, env.HOME),
    gitTimeoutMs: 20_000,
    sysctlBin: e.FACTORY_SYSCTL_BIN ?? '/usr/sbin/sysctl',
    lsofBin: e.FACTORY_LSOF_BIN ?? '/usr/sbin/lsof',
    deployLockDir: e.FACTORY_DEPLOY_LOCK_DIR ?? join(env.HOME || homedir(), DEPLOY_LOCK_HOME_DIR),
    psBin: e.FACTORY_PS_BIN ?? '/bin/ps',
    psCacheMs: e.FACTORY_PS_CACHE_MS ?? 10_000,
    topBin: e.FACTORY_TOP_BIN ?? '/usr/bin/top',
    vmStatBin: e.FACTORY_VM_STAT_BIN,
    launchctlBin: e.FACTORY_LAUNCHCTL_BIN ?? '/bin/launchctl',
    vmVolume: e.FACTORY_VM_VOLUME ?? '/System/Volumes/VM',
    memorySampleMs: e.FACTORY_MEMORY_SAMPLE_MS ?? 30_000,
    memoryRateWindowMs: e.FACTORY_MEMORY_RATE_WINDOW_MS ?? MIN_RATE_WINDOW_MS,
    loadPerCore: e.FACTORY_LOAD_PER_CORE ?? DEFAULT_LOAD_PER_CORE,
    cores: options.cores ?? availableParallelism(),
    memoryCeilings: {
      swapoutMbPer300s: DEFAULT_SWAPOUT_CEILING_MB,
      swapUsedPct: DEFAULT_SWAP_CEILING_PCT,
    },
    leadPace: e.FACTORY_LEAD_PACE ?? LEAD_PACE_STARTS,
    slots: e.FACTORY_SLOTS ?? 2,
    slotsMax: e.FACTORY_SLOTS_MAX,
    slotPassMs: 10 * 60_000,
    stepHosts: stepHostsOf(e),
    instaboxKey: e.FACTORY_INSTABOX_KEY?.trim() || null,
    home: env.HOME || homedir(),
    ciCapJobs: e.FACTORY_CI_CAP_JOBS ?? DEFAULT_CI_CAP_JOBS,
    stepBoxProjects: (e.FACTORY_STEP_BOX_PROJECTS ?? '').split(/[\s,]+/).filter((p) => p !== ''),
    tenantBudgetMib: DEFAULT_TENANT_BUDGET_MIB,
    tenantProject: DEFAULT_TENANT_PROJECT,
  }
}

/** The load ceiling that admission holds: the cores times `FACTORY_LOAD_PER_CORE`. */
export function hostRule(settings: Pick<PlanningSettings, 'loadPerCore' | 'cores'>) {
  return { loadCeiling: loadCeilingOf(settings.cores, settings.loadPerCore) }
}
