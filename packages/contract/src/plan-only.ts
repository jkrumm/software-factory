/**
 * Which changes `factory land` may take straight to the default branch of a pull-request repo: plan files and prose.
 * A strict allowlist, so a path that is not named here is a pull request. The prose rule is the review route's docs-only
 * reading (`agw review route`, agent-workflows): a `.md` or `.mdx` file that is not an instruction an agent reads.
 */

/** The plan file, and the folder of the one-file-per-row format. */
const PLAN_FILE = /^docs\/plan\.yaml$|^docs\/plan\//
/** Prose: a Markdown file. */
const PROSE = /\.mdx?$/
/** Instructions an agent reads, reviewed even as docs: the review route's `AGENT_FILE`, copied. */
const AGENT_FILE = /(^|\/)(AGENTS|CLAUDE|SKILL|REVIEW)\.md$|(^|\/)(rules|skills|agents|\.claude)\//

/** One path of a plan-only change: a plan file or a prose file that is no agent instruction. */
export const isPlanOnlyPath = (path: string): boolean =>
  !AGENT_FILE.test(path) && !path.split('/').includes('..') && (PLAN_FILE.test(path) || PROSE.test(path))

/** A change whose every path is plan-only. No path is no change, and no change is not plan-only. */
export const isPlanOnly = (paths: readonly string[]): boolean => paths.length > 0 && paths.every(isPlanOnlyPath)

/** The plan files among a plan-only change's paths: `factory plan check` reads each. */
export const planFilesOf = (paths: readonly string[]): string[] =>
  paths.filter((path) => path === 'docs/plan.yaml' || (path.startsWith('docs/plan/') && /\.ya?ml$/.test(path)))

/** The Markdown files among them: `make docs-check` reads the tree where the repo has it. */
export const proseFilesOf = (paths: readonly string[]): string[] => paths.filter((path) => PROSE.test(path))
