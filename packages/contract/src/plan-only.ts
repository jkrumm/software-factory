/**
 * Which changes `factory land` may take straight to the default branch of a pull-request repo: plan files and prose.
 * A strict allowlist, so a path that is not named here is a pull request. The prose rule is the review route's docs-only
 * reading (`agw review route`, agent-workflows): a `.md` file that is not an instruction an agent reads. An `.mdx` page is
 * no prose here: its site build compiles imports and expressions, so it takes the pull request and CI.
 */

/** The plan file, and the YAML files of the folder of the one-file-per-row format. */
const PLAN_FILE = /^docs\/plan\.yaml$|^docs\/plan\/.*\.ya?ml$/
/** Prose: a Markdown file (not MDX, which a site build compiles). */
const PROSE = /\.md$/
/** Instructions an agent reads, reviewed even as docs: the review route's `AGENT_FILE`, copied. */
const AGENT_FILE = /(^|\/)(AGENTS|CLAUDE|SKILL|REVIEW)\.md$|(^|\/)(rules|skills|agents|\.claude)\//

/** One path of a plan-only change: a plan file or a prose file that is no agent instruction. */
export const isPlanOnlyPath = (path: string): boolean =>
  !AGENT_FILE.test(path) && !path.split('/').includes('..') && (PLAN_FILE.test(path) || PROSE.test(path))

/** A change whose every path is plan-only. No path is no change, and no change is not plan-only. */
export const isPlanOnly = (paths: readonly string[]): boolean => paths.length > 0 && paths.every(isPlanOnlyPath)

const PLAN_FOLDER_FILE = /^docs\/plan\/(.+\.yaml|[^/]+\/plan\.md)$/

/**
 * A range of the plan folder's files alone (its `.yaml` rows and each plan's plan.md): the only range a repo that ships by push
 * lands without its own check. Any other path there, other Markdown included, keeps the check.
 */
export const isPlanFolderOnly = (paths: readonly string[]): boolean =>
  paths.length > 0 && paths.every((path) => PLAN_FOLDER_FILE.test(path))

/** The paths `factory plan check` reads, each told apart alone: the plan files and each plan's plan.md. */
export const planFilesOf = (paths: readonly string[]): string[] =>
  paths.filter((path) => PLAN_FILE.test(path) || PLAN_FOLDER_FILE.test(path))

/** The Markdown files among them: `make docs-check` reads the tree where the repo has it. */
export const proseFilesOf = (paths: readonly string[]): string[] => paths.filter((path) => PROSE.test(path))
