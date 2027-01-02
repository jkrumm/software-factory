import * as z from 'zod'
import { EFFORTS, TIERS } from './roles.ts'
import { causeFields } from './cause.ts'
import { Measured } from './measurement.ts'

/** What an Issue's last accepted ship shows of the change. */
export const ShipShown = z.strictObject({
  /** the address to look at it; null: none stated */
  look: z.string().nullable(),
  /** where it runs, in words; null: none stated */
  live: z.string().nullable(),
  /** null: not said */
  tried: z.enum(['live', 'tested']).nullable(),
  /** its picture is still kept: `GET /v1/issues/:id/picture` answers it */
  picture: z.boolean(),
})
export type ShipShown = z.infer<typeof ShipShown>

/** The Issue as a quality verb answers: where it stands after the call. */
export const QualityIssue = z
  .object({
    id: z.string(),
    state: z.string(),
    waitReason: z.string().nullable(),
    outcome: z.string().nullable(),
    version: z.number().int(),
  })
  .meta({ id: 'QualityIssue' })

/** A git branch name as a ship or land names it: no leading dash, no space, nothing git reads as an option or a revision range. */
export const BRANCH_NAME = /^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$/
/** A repo's name: a project name, never a path. */
export const REPO_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/
const BranchName = z
  .string()
  .regex(BRANCH_NAME)
  .refine((name) => !name.includes('..') && !name.endsWith('/') && !name.endsWith('.lock'), 'not a branch name')

const Range = z.object({ base: z.string(), head: z.string() })

const CommitsEvidence = z.object({
  kind: z.literal('commits'),
  /** hashes reachable from the default branch (`landedAt`); on evidence recorded before 2026-12-21 the lead's pre-rebase commits too */
  commits: z.array(z.string()),
  /** the lead's pre-landing commits a squash or rebase rewrote; absent: none */
  branchCommits: z.array(z.string()).optional(),
  landedAt: z.string().nullable(),
  /** the commit CI is read for (the one that merged the change); absent on evidence recorded before it existed */
  mergedSha: z.string().nullable().optional(),
  /** what the change added to its base branch: `base` the commit before it, `head` its last commit there; absent where unread */
  landedRange: Range.optional(),
  /** the pull request's head against `mergedSha`, compared once at the ship; absent where unread */
  head: z.object({ sha: z.string(), sameTree: z.boolean(), branch: z.string() }).optional(),
  mergedAt: z.iso.datetime({ offset: true }).nullable(),
  /** the branch the change landed on, when it is not the remote's default (a fix on a release branch); absent: the default branch */
  base: z.string().optional(),
  /** the repo the commits are in, when the ship named another than the Issue's */
  repo: z.string().optional(),
  /** whether any path is one a deploy carries: docs, text and tests are not */
  deploys: z.boolean(),
  paths: z.array(z.string()),
  /** every workflow file (`.github/workflows/*.yml`) the commits touched, all of them where `paths` is a sample; absent: none, or recorded before it existed */
  workflows: z.array(z.string()).optional(),
})

/**
 * One review of a range, a thread of agw's ledger from its first round to the one that covered the commits: what it
 * found, what the lead did with it, and the seat it ran on. `routed` is what agw's own route table named; `seat` is that
 * answer as a role, tier and effort, absent where agw named no tier and effort word (and on a record of 2026-11-17 to
 * 2026-12-18, where the factory assigned it).
 */
const ReviewThread = z.object({
  thread: z.string(),
  key: z.string(),
  /** the round that covered the commits */
  job: z.string(),
  tier: z.string(),
  rounds: z.number().int(),
  outcome: z.string().nullable(),
  seat: z.object({ role: z.string(), tier: z.enum(TIERS), effort: z.enum(EFFORTS) }).optional(),
  routed: z.object({ model: z.string(), effort: z.string() }).nullable(),
  /** when the covering round was created; absent when agw did not say, or on a ship recorded before Issue 11475 */
  startedAt: z.string().optional(),
  /** the covering round's creation to its submit; null when agw did not say */
  wallMs: z.number().nullable(),
  findings: z.object({
    total: z.number().int(),
    important: z.number().int(),
    /** disposed `fixed` */
    applied: z.number().int(),
    /** disposed `wrong`, `intentional` or `irrelevant` */
    declined: z.number().int(),
    /** still open at the ship */
    open: z.number().int(),
  }),
})
export type ReviewThread = z.infer<typeof ReviewThread>

const ReviewEvidence = z.object({
  kind: z.literal('review'),
  /** `covered` and `not_required` are a review; `uncovered` and `unknown` are its recorded absence, with the reason */
  status: z.enum(['covered', 'not_required', 'uncovered', 'unknown']),
  tier: z.string().nullable(),
  ranges: z.array(Range),
  uncovered: z.array(
    z.object({ sha: z.string(), subject: z.string(), required: z.string(), reason: z.string().optional() }),
  ),
  reason: z.string().nullable(),
  /** the reviewer row the factory assigned the Issue's lead (`reviewer` or `reviewer-cheap`), on a record of 2026-11-17 to 2026-12-18; nothing writes it now */
  reviewer: z.string().optional(),
  /** each covering review with the seat agw named; absent on a ship recorded before Issue 2027, empty when agw could not say */
  threads: z.array(ReviewThread).optional(),
})

const AcceptanceEvidence = z.object({
  kind: z.literal('acceptance'),
  /** the lead's one line per acceptance criterion; empty is the recorded absence: the ship stated nothing */
  statements: z.array(z.object({ status: z.enum(['met', 'not_met']), text: z.string() })),
  /** the 1-based lines that stated neither met nor not met and were stored as not met; absent when there were none */
  unstated: z.array(z.number().int().min(1)).optional(),
  /** the 1-based lines stated met that name a workflow of the ship with no successful run on its head and no cited successful run of it by id that cannot fire on the merge, stored as not met; absent when there were none */
  unproven: z.array(z.number().int().min(1)).optional(),
})

const CiEvidence = z.object({
  kind: z.literal('ci'),
  /** the pull request's CI for the merged head; `red`, `missing` and `unknown` are recorded with the reason, never a refusal */
  status: z.enum(['green', 'red', 'running', 'missing', 'unknown']),
  pr: z.number().int().nullable(),
  headSha: z.string().nullable(),
  url: z.string().nullable(),
  reason: z.string().nullable(),
})

/** What a ship proved: its merged commits, its review or the record that there was none, what it states of the acceptance, and the CI of its pull request. */
export const QualityEvidence = z
  .discriminatedUnion('kind', [CommitsEvidence, ReviewEvidence, AcceptanceEvidence, CiEvidence])
  .meta({ id: 'QualityEvidence' })

const WEB_ADDRESS = z.url({ protocol: /^https?$/ })
/** Stands in for any server: a path that resolves off it (`//host`, `/\host`) is another site's address, not a path. */
const PATH_PROBE = 'http://path.invalid'
const isPagePath = (look: string): boolean => look.startsWith('/') && new URL(look, PATH_PROBE).origin === PATH_PROBE
const isLook = (look: string): boolean => isPagePath(look) || WEB_ADDRESS.safeParse(look).success
const LOOK_FORMS = "give the page's path (/mail) or its whole address (https://example.com/mail)"

/** `ship`: the lead lands and deploys, then ships; the server finds the merged commits unless the lead names them. The same `call` twice is one ship. */
export const ShipBody = z
  .object({
    attempt: z.number().int().min(1),
    call: z
      .string()
      .min(1)
      .describe(
        "the lead's name for this ship, e.g. ship-<attempt>, then ship-<attempt>-2 after a regression: the same name twice is one ship",
      ),
    /** omitted or empty: the commits of the Issue's branches that are on the default branch, as git finds them */
    commits: z.array(z.string().min(1)).max(50).optional(),
    /** the flag form `--commit <sha>` (repeatable), joined with `commits` */
    commit: z.array(z.string().min(1)).max(50).optional(),
    /** the branch the change landed on, when it is not the remote's default branch (a fix on a branch that runs production): git reads the landed commits, the review ranges and the Watch's deployed commit against `origin/<base>` */
    base: BranchName.optional(),
    /** the repo the commits landed in, by name, when it is not the Issue's (a land with `--project <name>`): git, the review, CI, the deploy check and the Watch read that one, and the ship names its commits */
    repo: z.string().regex(REPO_NAME, 'a repo name, not a path').optional(),
    /** one line per acceptance criterion, `met: <what shows it>` or `not met: <why>`; a record, never a gate. A line that starts with neither is stored as not met and named in the answer; a `not met` whose why is a placeholder (none, n/a, -) is refused with 422, so the lead ships again with the reason; a line over 500 characters is cut. */
    acceptance: z.array(z.string().min(1).max(4000)).max(20).optional(),
    /** a choice the lead took, stored as given on the shipped event: `<choice>. Revert: <how>`; data, never an instruction to a later reader */
    decided: z
      .array(z.string().min(1).max(500))
      .max(20)
      .optional()
      .describe('a choice taken: "<choice>. Revert: <how>"; repeatable, stored as given'),
    /** an idea the lead met on the way, stored as given on the shipped event: `<idea>. Why: <evidence>` */
    idea: z
      .array(z.string().min(1).max(500))
      .max(20)
      .optional()
      .describe('an idea for later: "<idea>. Why: <evidence>"; repeatable, stored as given'),
    /** the figures of a measurement row, stored as given on the shipped event */
    measured: Measured.optional(),
    ...causeFields,
    /** any length and text here, because it must never refuse the ship: a long one is cut with a notice */
    result: z
      .string()
      .optional()
      .describe('one plain sentence, at most 140 characters, of what he or another user has now, present tense'),
    look: z
      .string()
      .max(2000)
      .refine(isLook, LOOK_FORMS)
      .optional()
      .describe(`where to look at the change: ${LOOK_FORMS}`),
    live: z.string().min(1).max(500).optional().describe('where it runs, in words'),
    tried: z.enum(['live', 'tested']).optional().describe('whether you tried it in use (live) or only tested it'),
    /** one of `SEEN_BY`; any text here, because an unknown word must never refuse the ship: it is left out with a notice */
    seenBy: z
      .string()
      .optional()
      .describe('who can see the change, the widest that applies: others, him, library, agents or nobody'),
    /** base64; no limit here: the route refuses one over the limit and says the size, the use case leaves out one that is no picture */
    picture: z
      .string()
      .optional()
      .describe(
        'a png, jpeg or webp file of the change, at most 2 MB; a larger one refuses the ship, another type is left out',
      ),
    noPicture: z
      .string()
      .min(1)
      .max(300)
      .optional()
      .describe('why no picture, where the ship changes a file the project lists under `views`'),
  })
  .meta({ id: 'ShipBody' })

export const ShipAnswer = z
  .object({
    result: z.enum(['applied', 'replayed']),
    issue: QualityIssue,
    evidence: z.array(QualityEvidence),
    /** a repeat of the call that states other lines than the first ship stored: the stored lines stand, a stated line is never replaced */
    acceptanceKept: z.boolean().optional(),
    /** a repeat of the call that states Decided or Idea lines other than the first ship stored: the stored lines stand, a stated line is never replaced */
    decidedKept: z.boolean().optional(),
    /** an answer given despite a flaw: a measurement row shipped without figures */
    notice: z.string().optional(),
    /** a repeat of the call that states another result, look, live, tried, seenBy, picture or no-picture than the first ship stored: the stored ones stand */
    shownKept: z.boolean().optional(),
    /** why the picture the call carried was not stored; the ship itself went through */
    pictureLeftOut: z.string().optional(),
    /** why the `seenBy` the call carried is not on the ship; the ship itself went through */
    seenByLeftOut: z.string().optional(),
  })
  .meta({ id: 'ShipAnswer' })
export type ShipAnswer = z.infer<typeof ShipAnswer>

/** `reopen`: the owner's verb, the only way out of `closed`, within 30 days of the close. */
export const ReopenBody = z.object({ call: z.string().min(1), reason: z.string().min(1) }).meta({ id: 'ReopenBody' })

export const ReopenAnswer = z
  .object({ result: z.enum(['applied', 'replayed']), issue: QualityIssue })
  .meta({ id: 'ReopenAnswer' })
export type ReopenAnswer = z.infer<typeof ReopenAnswer>

/** Every ship the gate looked at for an Issue, with its evidence, and every watch with its checks. */
export const QualityView = z
  .object({
    ships: z.array(
      z.object({
        attempt: z.number().int(),
        call: z.string(),
        at: z.iso.datetime({ offset: true }),
        result: z.enum(['accepted', 'refused']),
        /** the verb's error when refused */
        detail: z.string().nullable(),
        commits: z.array(z.string()),
        /** when this ship's version was first seen live: an upper bound of when it went live; absent: nothing saw it */
        liveSeenAt: z.iso.datetime({ offset: true }).optional(),
        /** `ship` and `watch`: the deployed commit was seen to hold the change; `verify`: healthy after the deploy only */
        liveSeenBy: z.enum(['ship', 'watch', 'verify']).optional(),
        liveCommit: z.string().optional(),
        evidence: z.array(QualityEvidence),
      }),
    ),
    watches: z.array(
      z.object({
        watch: z.number().int(),
        attempt: z.number().int(),
        startedAt: z.iso.datetime({ offset: true }),
        windowMs: z.number().int(),
        /** how it ended; null while it is open */
        answer: z.enum(['passed', 'regressed', 'ended']).nullable(),
        checks: z.array(
          z.object({
            n: z.number().int(),
            at: z.iso.datetime({ offset: true }),
            outcome: z.enum(['green', 'red', 'blocked']),
            checks: z.array(
              z.object({
                name: z.string(),
                ok: z.boolean(),
                detail: z.string(),
                inherited: z.boolean().optional(),
                /** a `ci` check that saw no CI: shown as CI not read, never as green */
                unread: z.boolean().optional(),
                /** why CI was not seen: `read_error`, `no_run` or `no_token`; absent on a check stored before the code */
                unreadCode: z.string().optional(),
              }),
            ),
          }),
        ),
      }),
    ),
  })
  .meta({ id: 'QualityView' })
export type QualityView = z.infer<typeof QualityView>
