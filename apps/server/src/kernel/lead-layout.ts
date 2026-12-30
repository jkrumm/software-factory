// fallow-ignore-file unused-export -- the open rows of docs/plan/lh read the rest
/**
 * The names of a lead on a lead host (`docs/plan/lh/plan.md` "Layout"): the folders on the host, where its container has
 * them, and the files, variables and refs inside. Host paths are relative to `LEAD_HOST_ROOT` in the remote user's home.
 */

export const LEAD_HOST_ROOT = 'factory-leads'

/** The container's user, and its home: the `~` of the container's paths. */
export const LEAD_USER = 'lead'
export const LEAD_HOME = `/home/${LEAD_USER}`

const CONTAINER_ROOT = '/factory'

/** One attempt's name in folders and refs: `<issue>-<attempt>`. */
export const leadKey = (issue: number, attempt: number): string => `${issue}-${attempt}`

export const LEAD_HOST_PATHS = {
  /** the default branch and start commits, filled by the mini */
  hub: (repo: string) => `hub/${repo}.git`,
  /** what this lead pushes */
  out: (key: string) => `out/${key}.git`,
  /** the checkout */
  work: (key: string) => `work/${key}`,
  sock: (key: string) => `sock/${key}`,
  /** the other public repos at their default branch */
  ref: 'ref',
  /** one of them: the checkout, or a folder with `LEAD_REF_NOTE` alone where the repo stays on the mini */
  refRepo: (repo: string) => `ref/${repo}`,
  spool: (key: string) => `spool/${key}`,
  /** the release's CLI and shims in `bin/`, the agent bundle in `claude/` */
  kit: (sha: string) => `kit/${sha}`,
  kitBin: (sha: string) => `kit/${sha}/bin`,
  kitAgent: (sha: string) => `kit/${sha}/claude`,
  account: (id: string) => `accounts/${id}`,
  /** the sessions, shared by the host's accounts */
  projects: 'projects',
  cache: 'cache',
} as const

export const LEAD_CONTAINER_PATHS = {
  hub: (repo: string) => `${CONTAINER_ROOT}/hub/${repo}.git`,
  out: (key: string) => `${CONTAINER_ROOT}/out/${key}.git`,
  work: (key: string) => `${CONTAINER_ROOT}/work/${key}`,
  sock: `${CONTAINER_ROOT}/sock`,
  ref: `${LEAD_HOME}/SourceRoot`,
  spool: `${CONTAINER_ROOT}/spool`,
  kit: `${CONTAINER_ROOT}/kit`,
  /** first on PATH: a hook exits 0 when `factory` is not found */
  kitBin: `${CONTAINER_ROOT}/kit/bin`,
  agent: `${LEAD_HOME}/.claude`,
  account: `${LEAD_HOME}/account`,
  projects: `${LEAD_HOME}/account/projects`,
  cache: `${CONTAINER_ROOT}/cache`,
} as const

/** The one socket in `sock/`; both socket variables name it. */
export const LEAD_SOCKET_FILE = 'api.sock'
export const LEAD_SOCKET_ENV = ['FACTORY_API_SOCKET', 'FACTORY_SOCKET'] as const
/** The file that says why a repo has no checkout in `ref/`. */
export const LEAD_REF_NOTE = 'README'
export const LEAD_SPOOL_ENV = 'FACTORY_SPOOL_DIR'
export const LEAD_ACCOUNT_ENV = 'CLAUDE_CONFIG_DIR'
/** The id of the attempt's account, which the `claude-account` shim prints (`deploy/leads/shims`). */
export const LEAD_ACCOUNT_ID_ENV = 'FACTORY_LEAD_ACCOUNT'

export const leadSaveRef = (key: string): string => `refs/factory/saves/${key}`
/** In the mini's repo: the save a silent host came back with after its attempt had ended. */
export const leadLateRef = (key: string): string => `refs/factory/late/${key}`
/** Under the data directory: the mini's copy of each remote attempt's transcripts, a folder per attempt. */
export const REMOTE_TRANSCRIPTS_DIR = 'remote-transcripts'

/**
 * Where the mini keeps its copy of a transcript the container names, `<mirror>/<key>/<project>/<file>`; null for any other
 * path. The words are the host's own, so no part of them may climb out.
 */
export function mirroredTranscript(mirror: string, key: string, path: string): string | null {
  const prefix = `${LEAD_CONTAINER_PATHS.projects}/`
  if (!path.startsWith(prefix)) return null
  const parts = path.slice(prefix.length).split('/')
  if (parts.length < 2 || parts.some((part) => part === '' || part === '.' || part === '..')) return null
  return [mirror, key, ...parts].join('/')
}
export const leadStepRef = (key: string): string => `refs/factory/steps/${key}`
