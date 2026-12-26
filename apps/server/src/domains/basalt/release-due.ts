/**
 * The release a consumer's ask waits for, as rules (row deep-loop-maintainer): a basalt-ui change whose changie fragment
 * names `Issues` waits no longer than `RELEASE_DUE_MS` for its release (basalt-ui `docs/release.md`). Pure: the read is a
 * port (`ports.ts`).
 */

const RELEASE_DUE_MS = 8 * 3_600_000

/** An open Issue of basalt-ui whose title starts so is the release under way: no second one is filed. */
const RELEASE_TITLE = /^release basalt-ui/i

/** A pending fragment that names the Issues it answers, and when its commit landed. */
export interface AskedFragment {
  committedAt: Date
  /** Issue numbers */
  issues: string[]
}

export interface PendingAsks {
  /** basalt-ui's newest release tag */
  tag: string
  asked: AskedFragment[]
}

/** The Issue numbers a changie fragment's `Issues` field names; empty with none. */
export const fragmentIssues = (text: string): string[] => /^\s*Issues:(.*)$/m.exec(text)?.[1]?.match(/\d+/g) ?? []

export interface ReleaseSheet {
  key: string
  title: string
  facts: Record<'why' | 'what' | 'change' | 'acceptance' | 'decided' | 'not', string>
}

/** The release Issue due at `now`, or null: nothing asked has waited long enough, or a release Issue is open. */
export function releaseDue(pending: PendingAsks, openTitles: readonly string[], now: Date): ReleaseSheet | null {
  const waited = pending.asked.some((f) => now.getTime() - f.committedAt.getTime() > RELEASE_DUE_MS)
  if (!waited || openTitles.some((title) => RELEASE_TITLE.test(title))) return null
  const asked = [...new Set(pending.asked.flatMap((f) => f.issues).map(Number))]
    .toSorted((a, b) => a - b)
    .map((n) => `issue_${n}`)
    .join(', ')
  return {
    key: `release-due:basalt-ui:${pending.tag}`,
    title: 'Release basalt-ui: an asked change waits',
    facts: {
      why: `A change an app asked for has waited more than ${RELEASE_DUE_MS / 3_600_000} hours for a release past ${pending.tag}.`,
      what: `The basalt-ui changes on master past ${pending.tag}. Asked: ${asked}.`,
      change: 'Release with `make release`, as docs/release.md says: it runs CI and takes the merge lock itself.',
      acceptance: `npm serves a basalt-ui release newer than ${pending.tag}.`,
      decided: 'An asked change waits at most eight hours for its release (basalt-ui docs/release.md).',
      not: "A major release: that is the owner's Decision.",
    },
  }
}
