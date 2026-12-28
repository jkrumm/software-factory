/**
 * What may show that a finding was already fixed before its lead starts: a failing Actions run its text links, or a
 * commit or pull request its text says fixed it. Only proof, never age. The text is outside data: nothing of it is
 * quoted back, only the numbers and shas looked up in the Issue's own repo.
 */

/** A thing the text names, to be looked up. */
export interface FixRefs {
  /** Actions runs, newest (largest id) first; `slug` as the address names it */
  runs: readonly { slug: string; id: number }[]
  pulls: readonly number[]
  commits: readonly string[]
}

/** What the lookup proved. */
export type FixedEvidence =
  | {
      kind: 'green'
      /** the linked failing run, and the newer one of the same workflow whose same jobs passed */
      failedUrl: string
      greenUrl: string
      branch: string
      sha: string
    }
  | { kind: 'pull'; number: number; branch: string; sha: string }
  | { kind: 'commit'; branch: string; sha: string }

/** The most of each the lookup is asked for: every one is a GitHub read or a few. */
const MAX_REFS = 3

const RUN = /https:\/\/github\.com\/([A-Za-z0-9._-]+\/[A-Za-z0-9._-]+)\/actions\/runs\/([0-9]{1,15})/g
/** "fixed by #12", "fixed on master in PR #12", "repaired with commit abc123def"; a bare "seen at <sha>" is none */
const CLAIM =
  /(\b(?:not|never)\s+(?:yet\s+)?)?\b(?:fixed|repaired|resolved)\b(?:\s+(?:already|now))?(?:\s+on\s+(?:master|main))?(?:\s+already)?\s*[:,]?\s*(?:in|by|with)\s+(?:PR\s+|pull request\s+|commit\s+)?(?:#([1-9][0-9]{0,8})\b|((?=[a-f]*[0-9])[0-9a-f]{9,40})\b)/gi

export function fixRefs(texts: readonly string[]): FixRefs {
  const runs = new Map<number, string>()
  const pulls = new Set<number>()
  const commits = new Set<string>()
  for (const text of texts) {
    for (const [, slug, id] of text.matchAll(RUN)) runs.set(Number(id), slug as string)
    for (const [, negated, pull, sha] of text.matchAll(CLAIM)) {
      if (negated) continue
      if (pull) pulls.add(Number(pull))
      else if (sha) commits.add(sha.toLowerCase())
    }
  }
  return {
    runs: [...runs]
      .sort(([a], [b]) => b - a)
      .slice(0, MAX_REFS)
      .map(([id, slug]) => ({ slug, id })),
    pulls: [...pulls].slice(-MAX_REFS),
    commits: [...commits].slice(-MAX_REFS),
  }
}

function line(found: FixedEvidence): string {
  const at = `\`${found.sha.slice(0, 9)}\``
  if (found.kind === 'green')
    return `- The linked run ${found.failedUrl} failed; the same jobs passed in the newer run ${found.greenUrl} on \`${found.branch}\` at ${at}.`
  if (found.kind === 'pull')
    return `- Pull request #${found.number}, which the text says fixed it, is merged into \`${found.branch}\` (${at}).`
  return `- Commit ${at}, which the text says fixed it, is on \`${found.branch}\`.`
}

/** The brief's first section of this attempt; empty evidence says nothing. */
export function fixedSection(evidence: readonly FixedEvidence[]): string {
  return `## Check first: this may already be fixed

Read from GitHub as this lead started:

${evidence.map(line).join('\n')}

Before any step over two minutes, run the finding's own check on origin's default branch. Gone: \`factory issue close\` it \`dropped\` with this as the evidence. A green run alone is no proof for a flaky or time-dependent check.`
}
