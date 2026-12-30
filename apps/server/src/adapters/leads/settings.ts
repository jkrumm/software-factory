import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { registryPath } from '@software-factory/accounts'
import { OPEN_WHEN, type OpenWhen, repoRootsOf } from '@software-factory/contract'
import * as z from 'zod'
import { parseEnv } from '../../kernel/env.ts'
import { readUntil, type TimedSetting } from '../../kernel/until.ts'
import { RESUME_DELAYS_MS, STAGGER_MS } from '../../domains/leads/apierror.ts'
import { MAX_REVIVE_TRIES, QUIESCE_AFTER_MS } from '../../domains/leads/quiesce.ts'
import { TYPE_GAP_MS } from '../../domains/leads/type-gap.ts'

/** `FACTORY_LANDING_HANDOVER` as read: whether landings are handed over, or off until an instant. */
function handoverForm(text: string, ctx: z.RefinementCtx): { on: boolean; offUntil: Date | null } {
  if (text === 'on' || text === 'off') return { on: text === 'on', offUntil: null }
  const timed = readUntil(text)
  if (timed?.value === 'off') return { on: false, offUntil: timed.until }
  ctx.addIssue({ code: 'custom', message: `not "on", "off" or "off until <ISO time>": ${text}` })
  return z.NEVER
}

const Env = z.object({
  /** the home directory the defaults are built from; the one reader of it: the checkpoints, the intake and the ask queue take `home` from these settings */
  HOME: z.string().min(1),
  /** the herdr-core client (hc) that a lead terminal runs through */
  HC_BIN: z.string().min(1).optional(),
  /** another herdr-core session than the default one (tests) */
  HC_SESSION: z.string().min(1).optional(),
  /** the claude binary a lead runs; unset, the one on PATH */
  FACTORY_CLAUDE_BIN: z.string().min(1).optional(),
  /** the launcher that starts an OpenCode lead (the open seat's one setting); unset, dotfiles' `scripts/oc-lead` */
  FACTORY_OPENCODE_BIN: z.string().min(1).optional(),
  /** when the open seat takes work: `always` (the default) or `claude-short`, only while every Claude account is closed on its weekly window */
  FACTORY_OPEN_WHEN: z.enum(OPEN_WHEN).optional(),
  /** colon-separated directories a lead repo must be inside, `$HOME/SourceRoot` when unset (`repoRootsOf`, which `factory plan check` reads too); the one reader on the server: planning takes `repoRoots` from these settings */
  FACTORY_REPO_ROOTS: z.string().min(1).optional(),
  /** colon-separated single repos a lead may work in, outside the roots; the one reader of it: planning takes `repoAllow` from these settings */
  FACTORY_REPO_ALLOW: z.string().min(1).optional(),
  /** the role table; config/roles.json of this checkout when unset */
  FACTORY_ROLES_FILE: z.string().min(1).optional(),
  /** a stand-in (tests) for the server's own step that marks a lead's folder trusted before it starts */
  FACTORY_PRETRUST_BIN: z.string().min(1).optional(),
  /** where factory hook spools events until the server reads them */
  FACTORY_SPOOL_DIR: z.string().min(1).optional(),
  /** the unix socket factory hook posts events to */
  FACTORY_SOCKET: z.string().min(1).optional(),
  /** where a finished attempt's transcripts are archived */
  FACTORY_ARCHIVE_DIR: z.string().min(1).optional(),
  /** an attempt's archived transcripts are deleted this many days after they were archived; 0 keeps them */
  FACTORY_ARCHIVE_RETENTION_DAYS: z.coerce.number().int().min(0).optional(),
  /** the oldest archived transcripts (subagents' files first) are deleted while they take more GiB than this; 0 sets no bound */
  FACTORY_ARCHIVE_MAX_GIB: z.coerce.number().min(0).optional(),
  /** after a restart, how long a live terminal may run no agent before its lead counts as lost */
  FACTORY_GRACE_MS: z.coerce.number().int().min(0).optional(),
  /** how long a note waits for a working lead's turn to end before it is typed into the turn */
  FACTORY_FORCE_NOTE_MS: z.coerce.number().int().min(0).optional(),
  /** how long a lead's hooks must call its turn ended before an empty input box on the screen beats the core's status */
  FACTORY_IDLE_SCREEN_MS: z.coerce.number().int().min(0).optional(),
  /** the waits before each `continue` after an API error, comma-separated ms (the length is the number of resumes) */
  FACTORY_API_RESUME_MS: z
    .string()
    .regex(/^\d+(,\d+){0,9}$/)
    .optional(),
  /** the gap between two notes or nudges typed into leads in the first minutes after a server start; 0 is off */
  FACTORY_TYPE_GAP_MS: z.coerce.number().int().min(0).optional(),
  /** a turn open and silent this long has its transcript read for an API error */
  FACTORY_API_DETECT_MS: z.coerce.number().int().min(0).optional(),
  /** how often a session's transcript is read for an API error, at most */
  FACTORY_API_PROBE_MS: z.coerce.number().int().min(0).optional(),
  /** whether a landing goes to a light session before the merge window (`on`, the default); `off`: the lead that built it lands it; `off until 2027-01-04T00:00:00Z`: off before that instant, on from it */
  FACTORY_LANDING_HANDOVER: z.string().transform(handoverForm).optional(),
  /** a waiting lead is dormant (its `claude` ended) after this long */
  FACTORY_QUIESCE_AFTER_MS: z.coerce.number().int().min(0).optional(),
})

/** The plugin that reports an OpenCode lead's turns, in this checkout or release. */
const CHECKOUT_OPENCODE_PLUGIN = fileURLToPath(
  new URL('../../../../../integrations/opencode/factory-lead', import.meta.url),
)

/** The tracked table of this checkout or release: `config/roles.json`. */
const DEFAULT_ROLES_FILE = fileURLToPath(new URL('../../../../../config/roles.json', import.meta.url))

export interface LeadSettings {
  hcBin: string
  hcSession: string | undefined
  claudeBin: string | undefined
  /** the launcher of an OpenCode lead */
  openCodeBin: string
  /** where the launcher keeps its session databases */
  openCodeDbDir: string
  /** when the open seat takes work (`FACTORY_OPEN_WHEN`) */
  openWhen: OpenWhen
  /** the plugin directory the launcher loads into an OpenCode lead: the live release's, else this checkout's */
  openCodePlugin: string
  /** the directories a lead's repo must be inside */
  repoRoots: string[]
  /** single repos admitted outside the roots: absolute paths of the repos themselves */
  repoAllow: string[]
  rolesFile: string
  /** the account registry: where the package resolves it (`CLAUDE_ACCOUNTS_REGISTRY`, the per-user file, the legacy shared one) */
  accountsFile: string
  /** unset, the server writes the folder-trust entry itself */
  pretrustBin: string | undefined
  spoolDir: string
  socket: string
  archiveDir: string
  /** days an archived attempt is kept; 0 forever */
  archiveRetentionDays: number
  /** disk the archive may take, GiB; 0 sets no bound */
  archiveMaxGib: number
  home: string
  graceMs: number
  forceNoteAfterMs: number
  idleScreenMs: number
  /** the waits before each `continue` after a transient API error: 1 min, 3, 10, 10, 10 */
  resumeDelaysMs: number[]
  /** between two `continue`s into the leads of one edge incident */
  resumeStaggerMs: number
  /** between two notes or nudges typed into leads after a server start (`app/type-pace.ts`) */
  typeGapMs: number
  /** a turn open and silent this long has the end of its transcript read for an API error */
  apiErrorDetectMs: number
  /** a session's transcript is read at most this often */
  apiErrorProbeMs: number
  /** whether a landing goes to a light session at this instant (`FACTORY_LANDING_HANDOVER`) */
  landingHandover: (at: Date) => boolean
  /** the settings written with an end (`<value> until <time>`), listed under what the owner set while they hold */
  timed: TimedSetting[]
  /** how long a lead's Issue waits, quiet, before its `claude` is ended */
  quiesceAfterMs: number
  /** failed resumes of a dormant session after which its lead is called gone */
  maxReviveTries: number
  /** the shared agent token, never the owner's: `FACTORY_TOKEN` of a terminal that is no lead's and no member's (a lead gets its own, `leadToken`) */
  agentToken: string | undefined
  /** `FACTORY_URL` of a lead's terminal: the API's loopback address; unset without a port */
  apiUrl: string | undefined
}

/** What a lead's terminal reaches the API with: the server's own settings (`settings.ts` reads `FACTORY_AGENT_TOKEN` and `PORT`). */
export interface LeadApi {
  agentToken?: string | undefined
  port?: number | undefined
}

/** The leads' settings from the environment; throws one message naming every bad key. */
export function loadLeadSettings(env: Record<string, string | undefined>, api: LeadApi = {}): LeadSettings {
  const e = parseEnv(Env, env)
  const roots = repoRootsOf(e)
  if (roots.some((root) => !root.startsWith('/'))) {
    throw new Error(`FACTORY_REPO_ROOTS must be colon-separated absolute paths, got: ${e.FACTORY_REPO_ROOTS}`)
  }
  const allow = (e.FACTORY_REPO_ALLOW ?? '').split(':').filter(Boolean)
  if (allow.some((repo) => !repo.startsWith('/'))) {
    throw new Error(`FACTORY_REPO_ALLOW must be colon-separated absolute paths, got: ${e.FACTORY_REPO_ALLOW}`)
  }
  const handover = e.FACTORY_LANDING_HANDOVER
  // The live release follows a deploy; a lead started on it loads the plugin of the release that runs.
  const livePlugin = `${e.HOME}/.software-factory/current/integrations/opencode/factory-lead`
  return {
    hcBin: e.HC_BIN ?? 'hc',
    hcSession: e.HC_SESSION,
    claudeBin: e.FACTORY_CLAUDE_BIN,
    // the launcher's own default (dotfiles `scripts/oc-lead`)
    openCodeDbDir: `${e.HOME}/.local/share/opencode/lead`,
    openCodeBin: e.FACTORY_OPENCODE_BIN ?? `${e.HOME}/SourceRoot/dotfiles/scripts/oc-lead`,
    openWhen: e.FACTORY_OPEN_WHEN ?? 'always',
    openCodePlugin: existsSync(livePlugin) ? livePlugin : CHECKOUT_OPENCODE_PLUGIN,
    repoRoots: roots,
    repoAllow: allow,
    rolesFile: e.FACTORY_ROLES_FILE ?? DEFAULT_ROLES_FILE,
    accountsFile: registryPath(),
    pretrustBin: e.FACTORY_PRETRUST_BIN,
    spoolDir: e.FACTORY_SPOOL_DIR ?? `${e.HOME}/.local/share/factory/spool`,
    socket: e.FACTORY_SOCKET ?? `${e.HOME}/.local/share/factory/hook.sock`,
    archiveDir: e.FACTORY_ARCHIVE_DIR ?? `${e.HOME}/.local/share/factory/archive`,
    archiveRetentionDays: e.FACTORY_ARCHIVE_RETENTION_DAYS ?? 90,
    archiveMaxGib: e.FACTORY_ARCHIVE_MAX_GIB ?? 5,
    home: e.HOME,
    graceMs: e.FACTORY_GRACE_MS ?? 120_000,
    forceNoteAfterMs: e.FACTORY_FORCE_NOTE_MS ?? 30_000,
    idleScreenMs: e.FACTORY_IDLE_SCREEN_MS ?? 5 * 60_000,
    resumeDelaysMs: e.FACTORY_API_RESUME_MS ? e.FACTORY_API_RESUME_MS.split(',').map(Number) : [...RESUME_DELAYS_MS],
    resumeStaggerMs: STAGGER_MS,
    typeGapMs: e.FACTORY_TYPE_GAP_MS ?? TYPE_GAP_MS,
    apiErrorDetectMs: e.FACTORY_API_DETECT_MS ?? 45_000,
    apiErrorProbeMs: e.FACTORY_API_PROBE_MS ?? 20_000,
    landingHandover: (at) => {
      if (!handover) return true
      return handover.offUntil ? at >= handover.offUntil : handover.on
    },
    timed: handover?.offUntil
      ? [
          {
            name: 'FACTORY_LANDING_HANDOVER',
            value: 'off',
            until: handover.offUntil,
            holds: 'Every lead lands its own work',
          },
        ]
      : [],
    quiesceAfterMs: e.FACTORY_QUIESCE_AFTER_MS ?? QUIESCE_AFTER_MS,
    maxReviveTries: MAX_REVIVE_TRIES,
    agentToken: api.agentToken,
    apiUrl: api.port ? `http://127.0.0.1:${api.port}` : undefined,
  }
}
