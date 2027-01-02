/**
 * The release a consumer's ask waits for, as rules (row deep-loop-maintainer): a basalt-ui change whose changie fragment
 * names `Issues` waits no longer than `ASKED_DUE_MS` for its release, any other pending fragment no longer than
 * `PENDING_DUE_MS` (basalt-ui `docs/release.md`). While a plan released together lands there only the second limit counts,
 * and its last change makes the release due at once. Pure: the read is a port (`ports.ts`).
 */

const HOUR_MS = 3_600_000
/** An asked change waits no longer than this: a release takes 30 to 60 minutes and waits in line. */
const ASKED_DUE_MS = 5 * HOUR_MS
/** Any other pending fragment waits no longer than this. */
const PENDING_DUE_MS = 24 * HOUR_MS

/** An open Issue of basalt-ui whose title starts so is the release under way: no second one is filed. */
const RELEASE_TITLE = /^release basalt-ui/i

/** A pending fragment, and when its commit landed. */
export interface PendingFragment {
  committedAt: Date
  /** Issue numbers the fragment answers; empty for one that names none */
  issues: string[]
}

export interface PendingAsks {
  /** basalt-ui's newest release tag */
  tag: string
  /** every pending fragment of basalt-ui past that tag, asked or not */
  fragments: PendingFragment[]
}

/** The Issue numbers a changie fragment's `Issues` field names; empty with none. */
export const fragmentIssues = (text: string): string[] => /^\s*Issues:(.*)$/m.exec(text)?.[1]?.match(/\d+/g) ?? []

export interface ReleaseSheet {
  key: string
  title: string
  facts: Record<'why' | 'what' | 'change' | 'acceptance' | 'decided' | 'not', string>
}

/** A plan released together: `lands` while rows of it are still to land here, then when its last row landed. */
export type PlanPhase = 'lands' | { landedAt: Date }

/** The release Issue due at `now`, or null: a change has waited past its limit, or a release Issue is open. */
export function releaseDue(
  pending: PendingAsks,
  openTitles: readonly string[],
  now: Date,
  plan: PlanPhase | null = null,
): ReleaseSheet | null {
  const waited = (limit: number) => pending.fragments.filter((f) => now.getTime() - f.committedAt.getTime() > limit)
  // a change younger than the plan's last landing is not the plan's: its own release has left
  const planDone = plan !== null && plan !== 'lands' && pending.fragments.some((f) => f.committedAt <= plan.landedAt)
  const askedWaited = (plan === 'lands' ? [] : waited(ASKED_DUE_MS)).filter((f) => f.issues.length > 0)
  const anyWaited = waited(PENDING_DUE_MS)
  if (
    (!planDone && askedWaited.length === 0 && anyWaited.length === 0) ||
    openTitles.some((title) => RELEASE_TITLE.test(title))
  ) {
    return null
  }
  const asked = [...new Set(pending.fragments.flatMap((f) => f.issues).map(Number))]
    .toSorted((a, b) => a - b)
    .map((n) => `issue_${n}`)
    .join(', ')
  const count = pending.fragments.length
  return {
    key: `release-due:basalt-ui:${pending.tag}`,
    title: 'Release basalt-ui: a change waits',
    facts: {
      why: planDone
        ? `Every change of its plan has landed, and they leave in one release past ${pending.tag}.`
        : askedWaited.length > 0
          ? `An asked change has waited more than ${ASKED_DUE_MS / HOUR_MS} hours for a release past ${pending.tag}.`
          : `A change has waited more than ${PENDING_DUE_MS / HOUR_MS} hours for a release past ${pending.tag}.`,
      what: `The ${count} basalt-ui ${count === 1 ? 'change' : 'changes'} on master past ${pending.tag}. Asked: ${asked || 'none'}.`,
      change: 'Release with `make release`, as docs/release.md says: it runs CI and takes the merge lock itself.',
      acceptance: `npm serves a basalt-ui release newer than ${pending.tag}.`,
      decided: `An asked change waits at most ${ASKED_DUE_MS / HOUR_MS} hours for its release, any other change at most ${PENDING_DUE_MS / HOUR_MS} (plan ld-fix-due).`,
      not: "A major release: that is the owner's Decision.",
    },
  }
}
