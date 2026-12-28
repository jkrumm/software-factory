import * as z from 'zod'
import { CheckoutPath, JudgeCase } from './case-file.ts'
import { ImageAnchor, ImageAnchorInput } from './image-anchor.ts'
import { ISSUE_ID_META, IssueRefInput, MAX_AFTER_IDS } from './issues.ts'

/**
 * Where the factory stops for a person: Decisions, artifacts, Errands and the owner's line (`docs/language.md`, "Where
 * the owner comes in"). Request bodies are deliberately loose: the server names each missing field itself (422
 * `missing_field`), which a schema failure would not.
 */

const iso = z.iso.datetime({ offset: true })

/**
 * What a Decision is: one question with its case. The class says why the choice is the owner's (anything else is the lead's,
 * the order "Decide and note it"); the exhibit shows the change where prose would narrate it. The limits are the form's:
 * `apps/server/src/domains/checkpoints/decision.ts` refuses each by name, `factory issue ask --help --full` states them.
 */
export const DECISION_CLASSES = ['spend', 'direction', 'irreversible', 'people', 'security'] as const
export type DecisionClass = (typeof DECISION_CLASSES)[number]

/**
 * Classes that reached the owner once: stored Decisions still hold them, and an ask in one of them, as in none, is the
 * lead's to decide. Only a reader of stored Decisions takes a `StoredDecisionClass`.
 */
export const RETIRED_DECISION_CLASSES = ['own_surface', 'owner_fact', 'look'] as const
export const STORED_DECISION_CLASSES = [...DECISION_CLASSES, ...RETIRED_DECISION_CLASSES] as const
export type StoredDecisionClass = (typeof STORED_DECISION_CLASSES)[number]

/** What each class covers, in the words the card uses. */
export const DECISION_CLASS_WORDS: Record<StoredDecisionClass, string> = {
  direction: 'what a product does for its users where no direction is stated',
  look: 'a choice of taste on what he will see, with two built variants or a described pair',
  own_surface: 'a new step or surface for the owner himself',
  spend: 'money, or a platform that locks in',
  security: 'who is trusted or let in',
  people: "other people's or company data",
  irreversible: 'a change that cannot be undone',
  owner_fact: 'a fact only he holds',
}

export const DECISION_LIMITS = {
  whyYours: 140,
  question: 200,
  label: 80,
  leadsTo: 160,
  cost: 160,
  checkedLines: 3,
  checkedLine: 160,
  optionsMin: 2,
  optionsMax: 4,
  /** the form's own text cap */
  text: 4000,
  /** an exhibit's line, cell or caption */
  exhibitLines: 3,
  exhibitLine: 160,
  diagramNodes: 12,
  diagramChars: 2000,
  tableCriteria: 4,
  tableCriterion: 40,
  tableCell: 80,
  figures: 3,
  figureLabel: 40,
  figureValue: 24,
  figureUnit: 24,
} as const

export const EXHIBIT_KINDS = ['before_after', 'pictures', 'diagram', 'table', 'numbers'] as const
export type ExhibitKind = (typeof EXHIBIT_KINDS)[number]

/**
 * One exhibit: the change shown, not narrated. `before_after`: today and after, up to three lines each. `pictures`: one picture
 * per option, each an https link as written in the linked Spec (same viewport and crop). `diagram`: one Mermaid figure of up to
 * twelve nodes, the one `apps/console/scripts/diagram.ts` draws for an artifact. `table`: the options against up to four
 * criteria. `numbers`: up to three figures with their units.
 */
export const Exhibit = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('before_after'), today: z.array(z.string()), after: z.array(z.string()) }),
  z.object({
    kind: z.literal('pictures'),
    pictures: z.array(z.object({ option: z.string(), image: z.string() })),
  }),
  z.object({ kind: z.literal('diagram'), caption: z.string(), mermaid: z.string() }),
  z.object({
    kind: z.literal('table'),
    criteria: z.array(z.string()),
    rows: z.array(z.object({ option: z.string(), cells: z.array(z.string()) })),
  }),
  z.object({
    kind: z.literal('numbers'),
    figures: z.array(z.object({ label: z.string(), value: z.string(), unit: z.string() })),
  }),
])
export type Exhibit = z.infer<typeof Exhibit>

const Option = z.object({
  label: z.string(),
  reversible: z.boolean(),
  cost: z.string(),
  /** what gets built if it is chosen; null on a Decision asked before the form had it */
  leadsTo: z.string().nullable(),
})
const NoAnswer = z.object({
  consequence: z.string(),
  default: z.string().nullable(),
  waitMinutes: z.number().int().nullable(),
})

/** The option and no-answer forms of a request: every property optional, so a missing one is named by the use case. */
const OptionInput = z.object({
  label: z.string().optional(),
  leadsTo: z.string().optional(),
  cost: z.string().optional(),
  reversible: z.boolean().optional(),
})
const NoAnswerInput = z.object({
  consequence: z.string().optional(),
  default: z.string().nullable().optional(),
  waitMinutes: z.number().int().nullable().optional(),
})

const STEPS = ['policy', 'judge', 'default', 'owner'] as const
const ANSWERERS = [...STEPS, 'orchestrator', 'owner:hermes', 'permission'] as const
const ARTIFACT_KINDS = ['concept', 'spec', 'decision', 'report'] as const

/** How an artifact's content is written: Markdown, an HTML page, or a view (a JSON spec of bound figures: `view-spec.ts`). */
export const ARTIFACT_FORMATS = ['markdown', 'html', 'view'] as const
export type ArtifactFormat = (typeof ARTIFACT_FORMATS)[number]
export const VERDICTS = ['looks_good', 'with_notes', 'changes', 'no_longer_applies'] as const

/**
 * Who a verdict came from: the owner, the factory for him (a default after the wait, a settle by rule, a withdrawal), or his
 * delegate, the orchestrator, on a Spec that is no owner gate (he can reopen it with a verdict of his own). One the
 * orchestrator records on his word is the owner's, with `relayedBy`.
 */
const VERDICT_GIVERS = ['owner', 'factory', 'orchestrator'] as const

/** Where the Issue stands after the write, and the effects it planned (a `note_lead` among them). */
const IssueMove = z.object({
  state: z.string(),
  waitReason: z.string().nullable(),
  version: z.number().int(),
  effects: z.array(z.object({ kind: z.string(), key: z.string() })),
})

const Step = z.object({
  step: z.enum(STEPS),
  outcome: z.enum(['answered', 'passed', 'rejected', 'failed', 'open', 'back']).nullable(),
  at: iso.nullable(),
  detail: z.string().nullable(),
})

export const DecisionView = z
  .object({
    id: z.string(),
    issueId: z.string(),
    repo: z.string(),
    attempt: z.number().int(),
    /** why the choice is the owner's; null on a Decision asked before the class existed */
    class: z.enum(STORED_DECISION_CLASSES).nullable(),
    whyYours: z.string().nullable(),
    question: z.string(),
    recommendation: z.string(),
    checked: z.string(),
    options: z.array(Option),
    /** the change shown, or null */
    exhibit: Exhibit.nullable(),
    /** the Spec the question belongs to, or null */
    spec: z.string().nullable(),
    noAnswer: NoAnswer,
    askedAt: iso,
    /** the time the default is taken; null when the Decision has none */
    defaultAt: iso.nullable(),
    status: z.enum(['open', 'answered', 'withdrawn']),
    answer: z.string().nullable(),
    settledBy: z.enum(ANSWERERS).nullable(),
    source: z.string().nullable(),
    answeredAt: iso.nullable(),
    withdrawnReason: z.string().nullable(),
    /** why the lead held the work for this answer (`issue ask --hold`) */
    hold: z.string().nullable(),
    /** the option that holds since the owner changed or confirmed the answer; null while he has not */
    changedTo: z.string().nullable(),
    changedAt: iso.nullable(),
    changedNote: z.string().nullable(),
    changedBy: z.enum(['owner', 'orchestrator', 'owner:hermes']).nullable(),
    /** the Issue filed to undo a closed Issue's work */
    changeIssue: z.string().nullable(),
    /** the path to the answer: every step tried, in order */
    path: z.array(Step),
    /** the stored step of the Judge, from when a model answered first (its outcome and reason); null on a later Decision */
    judge: z.object({ outcome: Step.shape.outcome, detail: z.string().nullable(), at: iso.nullable() }).nullable(),
  })
  .meta({ id: 'DecisionView' })
export type DecisionView = z.infer<typeof DecisionView>

// -- Decisions --------------------------------------------------------------------------------------------------------

export const AskBody = z
  .object({
    attempt: z.number().int().min(1),
    /** why the choice is the owner's: one of `DECISION_CLASSES`; any other ask is the lead's to decide */
    class: z.string().optional(),
    /** one line: why this is his and not yours */
    whyYours: z.string().optional(),
    question: z.string().optional(),
    recommendation: z.string().optional(),
    /** at most three lines of 160 characters */
    checked: z.string().optional(),
    /** a JSON array of 2 to 4 `{label, leadsTo, cost, reversible}` */
    options: z
      .array(OptionInput)
      // documentation only: the use case refuses the count with every other violation
      .meta({ minItems: DECISION_LIMITS.optionsMin, maxItems: DECISION_LIMITS.optionsMax })
      .optional(),
    /** one optional exhibit, a JSON object whose `kind` is one of `EXHIBIT_KINDS` */
    exhibit: z
      .record(z.string(), z.unknown())
      .meta({ 'x-shape': `{kind: ${EXHIBIT_KINDS.join('|')}, ...}` })
      .optional(),
    /** the Spec the question belongs to (an artifact id) */
    artifact: z.string().optional(),
    /** a JSON object `{consequence, default, waitMinutes}` */
    noAnswer: NoAnswerInput.optional(),
    /**
     * after an ask answered with his standing words: the id of the one that covers your case (the Decision is settled with your
     * recommendation, at once), or `none`
     */
    under: z.string().max(64).optional(),
    /** why going on without him would waste days: the Issue waits for his answer, as for spend. Absent, a direction or irreversible question with a recommendation that can be taken back is answered at once */
    hold: z.string().trim().min(1).max(200).optional(),
    /** makes a repeated call one event, as on `ship` and `defer` */
    call: z.string().trim().min(1).max(128).optional(),
  })
  .meta({ id: 'AskBody' })

export const AskRaised = z
  .object({
    result: z.enum(['applied', 'replayed', 'amended']),
    decision: DecisionView,
    issue: IssueMove,
    /** with `under: none`, the standing words the Decision says do not cover it; on a Decision answered at once: go on */
    say: z.string().optional(),
  })
  .meta({ id: 'AskRaised' })

/** An ask of a class he answered "from now on": nothing was stored. Ask again with `--under`. */
export const AskOffered = z
  .object({
    decision: z.null(),
    permissions: z.array(z.object({ id: z.string(), words: z.string(), question: z.string(), given: iso })),
    say: z.string(),
  })
  .meta({ id: 'AskOffered' })

/** An ask that is not the owner's: nothing was stored and nothing waits. `say` is what the lead does instead. */
export const AskYours = z
  .object({ decision: z.null(), yours: z.literal(true), say: z.string() })
  .meta({ id: 'AskYours' })

export const AskReply = z.union([AskRaised, AskYours, AskOffered]).meta({ id: 'AskReply' })

/** Which field of an ask is too long (or too many), with the count it has and the most it may have: the `params` of an `AskLimits` issue. */
export interface AskLimitFault {
  /** the field as the server names it: `checked line 1`, `options[0].leadsTo`, `options` */
  field: string
  got: number
  max: number
  unit: 'characters' | 'lines' | 'options'
}

/**
 * The size limits of a Decision form (`DECISION_LIMITS`) as a schema over the `AskBody`, so a caller can refuse an over-long
 * field before the call. It is the CLI's check and not the server's route schema: the server reads the form itself and names every
 * violation at once (`readDecisionForm`), which a schema failure would not. A message reads as the server's does.
 */
export const AskLimits = z
  .looseObject({
    whyYours: z.string().optional(),
    question: z.string().optional(),
    recommendation: z.string().optional(),
    checked: z.string().optional(),
    options: z
      .array(
        z.looseObject({ label: z.string().optional(), leadsTo: z.string().optional(), cost: z.string().optional() }),
      )
      .optional(),
  })
  .superRefine((body, ctx) => {
    const add = (path: (string | number)[], fault: AskLimitFault) =>
      ctx.addIssue({
        code: 'custom',
        path,
        message:
          fault.unit === 'options'
            ? `${fault.field} (at most ${fault.max}, got ${fault.got})`
            : `${fault.field} (${fault.got} ${fault.unit}: at most ${fault.max})`,
        params: fault,
      })
    const chars = (path: (string | number)[], field: string, value: string | undefined, max: number) => {
      const got = value?.trim().length ?? 0
      if (got > max) add(path, { field, got, max, unit: 'characters' })
    }
    chars(['whyYours'], 'whyYours', body.whyYours, DECISION_LIMITS.whyYours)
    chars(['question'], 'question', body.question, DECISION_LIMITS.question)
    chars(['recommendation'], 'recommendation', body.recommendation, DECISION_LIMITS.label)
    const lines = (body.checked ?? '')
      .trim()
      .split(/\r?\n/)
      .filter((line) => line.trim() !== '')
    if (lines.length > DECISION_LIMITS.checkedLines) {
      add(['checked'], { field: 'checked', got: lines.length, max: DECISION_LIMITS.checkedLines, unit: 'lines' })
    }
    // the server counts a line as written (its own blank lines are dropped), so a line is not trimmed here
    for (const [i, line] of lines.entries()) {
      if (line.length > DECISION_LIMITS.checkedLine) {
        add(['checked'], {
          field: `checked line ${i + 1}`,
          got: line.length,
          max: DECISION_LIMITS.checkedLine,
          unit: 'characters',
        })
      }
    }
    const options = body.options ?? []
    if (options.length > DECISION_LIMITS.optionsMax) {
      add(['options'], { field: 'options', got: options.length, max: DECISION_LIMITS.optionsMax, unit: 'options' })
    }
    for (const [i, option] of options.slice(0, DECISION_LIMITS.optionsMax).entries()) {
      chars(['options', i, 'label'], `options[${i}].label`, option.label, DECISION_LIMITS.label)
      chars(['options', i, 'leadsTo'], `options[${i}].leadsTo`, option.leadsTo, DECISION_LIMITS.leadsTo)
      chars(['options', i, 'cost'], `options[${i}].cost`, option.cost, DECISION_LIMITS.cost)
    }
  })

export const AnswerBody = z
  .object({
    answer: z.string().optional(),
    /** the owner's words beside the option he chose: the lead hears them as a note of his, before the answer */
    note: z.string().max(4000).optional(),
    /** the digest of the form the answer was written for (a page's button): refused when the Decision was amended since */
    form: z.string().max(64).optional(),
    /** the answer holds for this project and class from now on (a standing word); a work project takes none */
    fromNowOn: z.boolean().optional(),
  })
  .meta({ id: 'AnswerBody' })

/** `issue` is null when the Decision was withdrawn: the Issue no longer waited for it. */
export const DecisionReply = z
  .object({
    decision: DecisionView,
    issue: IssueMove.nullable(),
    /** the standing word the answer stored (`fromNowOn`) */
    permission: z.string().optional(),
    /** why none was stored */
    notice: z.string().optional(),
  })
  .meta({ id: 'DecisionReply' })

// -- Standing words ---------------------------------------------------------------------------------------------------

export const PermissionView = z
  .object({
    id: z.string(),
    kind: z.enum(['answer', 'hands']),
    project: z.string(),
    class: z.string().nullable(),
    need: z.string().nullable(),
    matter: z.string().nullable(),
    question: z.string(),
    words: z.string(),
    /** the Decision or Errand he answered */
    sourceId: z.string(),
    givenAt: iso,
    filer: z.string(),
    withdrawnAt: iso.nullable(),
    withdrawnFiler: z.string().nullable(),
  })
  .meta({ id: 'PermissionView' })
export type PermissionView = z.infer<typeof PermissionView>

export const PermissionList = z.object({ permissions: z.array(PermissionView) }).meta({ id: 'PermissionList' })

export const PermissionReply = z.object({ permission: PermissionView }).meta({ id: 'PermissionReply' })

export const DecisionChangeBody = z
  .object({
    /** the option that holds from now on, by its label */
    option: z.string().optional(),
    /** his words beside it: the lead hears them, the filed Issue carries them */
    note: z.string().max(4000).optional(),
  })
  .meta({ id: 'DecisionChangeBody' })

/** `say` is what happened, in a line. */
export const DecisionChangeReply = z
  .object({ decision: DecisionView, issue: IssueMove.nullable(), say: z.string() })
  .meta({ id: 'DecisionChangeReply' })

/** `decision take-default`: the lead answers its own open Decision with the default it named, once it built on it. */
export const TakeDefaultBody = z.object({ attempt: z.number().int().min(1) }).meta({ id: 'TakeDefaultBody' })

export const DecisionList = z.object({ decisions: z.array(DecisionView) }).meta({ id: 'DecisionList' })

// -- Artifacts --------------------------------------------------------------------------------------------------------

/** A plan as `<project>/<plan>`. */
const PlanName = z
  .string()
  .max(200)
  // a second checkout of a directory name is the project `<name>~<hash>`
  .regex(/^[A-Za-z0-9._~-]+\/[A-Za-z0-9._-]+$/, 'a plan is <project>/<plan>')

/** The session that wrote a revision; `tool` and `machine` as the usage data knows that session, absent when it does not. */
export const ArtifactWriter = z.object({
  session: z.string(),
  tool: z.string().optional(),
  machine: z.string().optional(),
})

/** A plan an artifact belongs to, and how that was found (`stated`: `artifact new --plan`). */
export const ArtifactPlan = z.object({
  plan: z.string(),
  how: z.enum(['stated', 'issue', 'named', 'session', 'title']),
})

const RevisionView = z.object({
  /** null: the factory wrote it, the call said no session, or the reader may not know it */
  writer: ArtifactWriter.nullable().default(null),
  n: z.number().int(),
  sha256: z.string(),
  bytes: z.number().int(),
  note: z.string().nullable(),
  createdAt: iso,
})

/** One change since the owner last looked, in words. `new`: never opened; `revised`: a later revision and its note; `reply`: the lead's answer to his comment; `page`: a page added to a collection. */
export const SeenChange = z
  .object({ kind: z.enum(['new', 'revised', 'reply', 'page']), text: z.string(), at: iso.nullable() })
  .meta({ id: 'SeenChange' })

/** What changed on an artifact or collection since the owner's last look: `seenAt` is null when he has not looked, `changes` is empty when it stands as he saw it. */
const ChangedSinceSeen = z
  .object({ seenAt: iso.nullable(), changes: z.array(SeenChange) })
  .meta({ id: 'ChangedSinceSeen' })

const ArtifactSummary = z.object({
  id: z.string(),
  /** the Issue that owns it; null for a standalone artifact (`artifact new`), which names its `repo` instead */
  issueId: z.string().nullable(),
  /** the project a standalone artifact concerns; null when an Issue owns it (the Issue has the repo) */
  repo: z.string().nullable().default(null),
  /** the Issues it concerns besides its owner: `artifact new --issue`, `artifact link` */
  links: z.array(z.string()).default([]),
  kind: z.enum(ARTIFACT_KINDS),
  title: z.string(),
  format: z.enum(ARTIFACT_FORMATS),
  author: z.enum(['lead', 'factory']),
  createdAt: iso,
  /** a Report that asks for the owner's comments (`--comments-within`): from this time its author may take its defaults; null for one that asks nothing */
  commentsBy: iso.nullable().default(null),
  /** when `artifact retire` hid it from the list; null while it is shown (its address works either way) */
  retiredAt: iso.nullable().default(null),
  /** the collection it belongs to (`artifact collection`), at most one; null while it stands alone */
  collectionId: z.string().nullable().default(null),
  /** whether the owning Issue is closed; only the list reads it, null for a standalone artifact and on a single read */
  issueClosed: z.boolean().nullable().default(null),
  /** the owning Issue's project, for a list whose Issue cards do not reach that far back */
  issueRepo: z.string().nullable().default(null),
  /** what changed since the owner last looked; only the list reads it, null on a single read */
  changedSinceSeen: ChangedSinceSeen.nullable().default(null),
  /** how many revisions it has; the list counts them, a single read counts the `revisions` it carries */
  revisionCount: z.number().int().default(0),
  /** when its newest revision was made; null with none */
  latestRevisionAt: iso.nullable().default(null),
  /** the owner's comments on it that the lead has not answered; only the list reads it, 0 on a single read */
  openComments: z.number().int().default(0),
  /** when the owner last looked (his seen mark); null while he has not */
  readAt: iso.nullable().default(null),
  /** when the owner last opened its page, unlike `readAt` never set by a list's "mark read" or a relayed mark */
  openedAt: iso.nullable().default(null),
  /** the revision he had seen at that mark; null while he has not looked. Only the list reads it */
  readRevision: z.number().int().nullable().default(null),
  /** whether it is addressed to him (`addressedToOwner`): a Report no Issue owns, not retired, that asks or that he commented on */
  forOwner: z.boolean().default(false),
  /** who wrote its latest revision; null when unsaid, and in a list, which carries no revisions */
  writer: ArtifactWriter.nullable().default(null),
  /** the plans it belongs to; empty for the read token */
  plans: z.array(ArtifactPlan).default([]),
  /** the product of its repo, for a document no plan takes; null while it has one */
  product: z.string().nullable().default(null),
  revisions: z.array(RevisionView),
})

/**
 * A Report only: it asks for the owner's comments, and its author takes its defaults once he has opened it or after this
 * many hours. It is on Needs you until he opens it and holds nothing. 24 or more puts a morning letter inside the time.
 */
const CommentsWithin = z.number().int().min(1).max(720).optional()

export const SubmitBody = z
  .object({
    attempt: z.number().int().min(1),
    kind: z.enum(ARTIFACT_KINDS).optional(),
    title: z.string().optional(),
    /** `markdown` (the default), `html` or `view` (a Report only); not `format`, which is the CLI's own flag */
    contentFormat: z.enum(ARTIFACT_FORMATS).optional(),
    content: z.string().optional(),
    commentsWithin: CommentsWithin,
  })
  .meta({ id: 'SubmitBody' })

/**
 * `artifact new`: a Report no Issue owns, for the owner's comments. `repo` is a repo's directory name or a path inside a
 * source root (422 `repo_outside_roots`); `issue` lists the Issues it concerns. The same `key` again files nothing.
 */
export const NewArtifactBody = z
  .object({
    repo: z.string().optional(),
    /** only `report`: a Spec or Concept waits for a verdict, which an Issue's lead does */
    kind: z.enum(['report']).optional(),
    title: z.string().optional(),
    contentFormat: z.enum(ARTIFACT_FORMATS).optional(),
    content: z.string().optional(),
    issue: z.array(IssueRefInput).max(MAX_AFTER_IDS).optional(),
    /** the plans it belongs to, each `<project>/<plan>`; one the server does not know is stored and noticed */
    plan: z.array(PlanName).max(20).optional(),
    key: z.string().trim().min(1).max(200).optional(),
    commentsWithin: CommentsWithin,
  })
  .meta({ id: 'NewArtifactBody' })

/**
 * `artifact link`: the artifact also concerns this Issue, or (`plan`) these are its plans, in place of the ones it has.
 * One of the two is needed.
 */
export const LinkArtifactBody = z
  .object({ issue: IssueRefInput.optional(), plan: z.array(PlanName).max(20).optional() })
  .meta({ id: 'LinkArtifactBody' })

export const ReviseBody = z
  .object({
    attempt: z.number().int().min(1).optional(),
    content: z.string().optional(),
    note: z.string().optional(),
  })
  .meta({ id: 'ReviseBody' })

export const AnnotateBody = z
  .object({
    revision: z.number().int().min(1).optional(),
    author: z.enum(['owner', 'lead']).default('owner'),
    quote: z.string().optional(),
    path: z.string().optional(),
    /** which occurrence of the quote in the document's text it is (0-based); with the context it tells equal passages apart */
    occurrence: z.number().int().min(0).max(2_147_483_647).optional(),
    /** the text just before and just after the quote, about 32 normalised characters each */
    prefix: z.string().optional(),
    suffix: z.string().optional(),
    /** a comment on a picture: which one, and optionally a spot on it; the quote is then derived from it (`imageQuote`) */
    image: ImageAnchorInput.optional(),
    comment: z.string().optional(),
  })
  .meta({ id: 'AnnotateBody' })

export const EditAnnotationBody = z.object({ comment: z.string().optional() }).meta({ id: 'EditAnnotationBody' })

/** How a lead handled one of the owner's annotations: made the change, filed it for later, or said no. */
export const DISPOSITIONS = ['applied', 'deferred', 'declined'] as const

/** How a comment's place in a later revision was found: stated by the answerer, his own words, the words around them, the heading. */
export const PLACE_HOWS = ['stated', 'same', 'around', 'heading'] as const

/** The lead's answer to an annotation: the disposition, and a note (a deferral names the Issue or signal it filed, a decline its reason). */
export const AnnotationReplyBody = z
  .object({
    attempt: z.number().int().min(1).optional(),
    disposition: z.enum(DISPOSITIONS).optional(),
    note: z.string().optional(),
    /** words of the newest revision where the comment is answered */
    now: z.string().optional(),
  })
  .meta({ id: 'AnnotationReplyBody' })

export const VerdictBody = z
  .object({
    verdict: z.enum(VERDICTS).optional(),
    note: z.string().optional(),
    revision: z.number().int().min(1).optional(),
  })
  .meta({ id: 'VerdictBody' })

export const VerdictView = z
  .object({
    revision: z.number().int(),
    verdict: z.enum(VERDICTS),
    note: z.string().nullable(),
    at: iso,
    /** who gave it: `owner`; `factory` (the default after `SPEC_WAIT_HOURS`, a settle by rule, a withdrawal); or `orchestrator`, his delegate, until he gives his own */
    by: z.enum(VERDICT_GIVERS).default('owner'),
    /** an owner's verdict the orchestrator recorded on his word */
    relayedBy: z.literal('orchestrator').optional(),
  })
  .meta({ id: 'VerdictView' })

/** Who made a Spec owed: factory-triage's flag, the filer's, the Replan's own proposal, the lead's judgment. */
export const SPEC_SOURCES = ['triage', 'filer', 'replan', 'lead'] as const
export type SpecSource = (typeof SPEC_SOURCES)[number]

/**
 * A write on an artifact; `issue` is null when no event touched the Issue (a Report, an annotation, a Spec recorded as the
 * lead's plan). `next` tells the lead what follows when the write does not make the Issue wait (a Spec that is its plan).
 */
export const ArtifactReply = z
  .object({
    result: z.enum(['applied', 'replayed']),
    artifact: ArtifactSummary,
    verdict: VerdictView.nullable(),
    issue: IssueMove.nullable(),
    next: z.string().optional(),
    /** what the caller should know of an answer given all the same: a plan the server does not know */
    notice: z.string().optional(),
  })
  .meta({ id: 'ArtifactReply' })

const AnnotationDisposition = z.object({
  disposition: z.enum(DISPOSITIONS),
  note: z.string(),
  at: iso,
})

/** A comment sent to the agent of a chat: waiting, taken, answered. */
export const COMMENT_STATES = ['sent', 'reading', 'answered'] as const
export type CommentState = (typeof COMMENT_STATES)[number]

const AnnotationView = z.object({
  id: z.string(),
  revision: z.number().int(),
  quote: z.string(),
  path: z.string().nullable(),
  /** where the quote sits among its equal passages, and the text around it; null on a comment made without them */
  occurrence: z.number().int().nullable().default(null),
  prefix: z.string().nullable().default(null),
  suffix: z.string().nullable().default(null),
  /** the picture it hangs on; null for a comment on text */
  image: ImageAnchor.nullable().default(null),
  comment: z.string(),
  author: z.enum(['owner', 'lead']),
  at: iso,
  editedAt: iso.nullable(),
  /** the lead's answer; null until it gives one */
  disposition: AnnotationDisposition.nullable(),
  /** where it stands in the revision shown; null on a comment on the whole document, on a picture still there, and an unanchored one */
  now: z
    .object({
      quote: z.string(),
      occurrence: z.number().int().nullable(),
      prefix: z.string().nullable(),
      suffix: z.string().nullable(),
      path: z.string().nullable(),
      /** `heading`: only about here */
      how: z.enum(PLACE_HOWS),
    })
    .nullable()
    .default(null),
  /** his quote, where the passage shown says something else */
  was: z.string().nullable().default(null),
  /** where the comment stands with the agent of a chat; null: it was sent to none */
  state: z.enum(COMMENT_STATES).nullable().default(null),
})

/** One plan a document belongs to, as it stands today: the line above its text. */
export const ArtifactPlanLine = z.object({
  /** `<project>/<plan>`, which is also its address */
  plan: z.string(),
  how: z.enum(['stated', 'issue', 'named', 'session', 'title']),
  name: z.string(),
  /** null, with `sentence`: the plan could not be read, or the server holds nothing of it */
  state: z.enum(['later', 'over', 'proving', 'building', 'waiting']).nullable(),
  /** whom a waiting plan waits for; `you` is the owner */
  holder: z.string().nullable(),
  sentence: z.string().nullable(),
  /** its build rows built, of all */
  built: z.number().int(),
  total: z.number().int(),
  /** the steps the plan had when the document's newest revision was written; null when unknown */
  writtenFor: z.number().int().nullable(),
})
export type ArtifactPlanLine = z.infer<typeof ArtifactPlanLine>

export const ArtifactDetail = z
  .object({
    artifact: ArtifactSummary,
    /** the chat its document belongs to, where that chat is on; null for none, and for the read token */
    chat: z.object({ thread: z.number().int(), title: z.string() }).nullable().default(null),
    /** its plans as they stand now; empty for the read token and for the Console, which reads them on `/artifacts/:id/plans` */
    plans: z.array(ArtifactPlanLine).default([]),
    /** the newest document of the same kind written later for one of its plans */
    newer: z.object({ id: z.string(), title: z.string() }).nullable().default(null),
    /** the revision shown, and its content */
    revision: z.number().int(),
    content: z.string(),
    /** the hosts the Console loads Markdown pictures from over https (`FACTORY_CONSOLE_IMAGE_HOSTS`) */
    imageHosts: z.array(z.string()),
    /**
     * the pictures the revision links from those hosts, each by the hash of its address (`srcHash`), with the address of
     * the factory's copy; null: there is none, and the link ends when it ends
     */
    pictures: z.array(z.object({ hash: z.string(), path: z.string().nullable() })),
    /** annotations with a place in the revision shown (`now`), and those on the whole document or a picture still there */
    annotations: z.array(AnnotationView),
    /** annotations no place was found for: the "Unanchored" group */
    unanchored: z.array(AnnotationView),
    verdicts: z.array(VerdictView),
  })
  .meta({ id: 'ArtifactDetail' })
export type ArtifactDetail = z.infer<typeof ArtifactDetail>

/** The plans of one document as they stand now, read apart from the document so that the document never waits for them. */
/** One place where a document differs from an older revision, anchored in the newer text as a comment is. */
export const ArtifactChange = z.object({
  n: z.number().int(),
  kind: z.enum(['added', 'changed', 'removed', 'picture']),
  /** the kind of block it stands in */
  block: z.enum(['heading', 'paragraph', 'item', 'row', 'caption', 'code', 'picture']),
  quote: z.string(),
  occurrence: z.number().int(),
  prefix: z.string(),
  suffix: z.string(),
  path: z.string(),
  was: z.string().nullable(),
  picture: z.number().int().nullable(),
})
export type ArtifactChange = z.infer<typeof ArtifactChange>

/** What is new in a document between two revisions (`GET /v1/artifacts/:id/changes`). */
export const ArtifactChanges = z
  .object({
    artifact: z.string(),
    /** null when the owner never opened the document and no `from` was given: then there are no changes */
    from: z.number().int().nullable(),
    to: z.number().int(),
    share: z.number(),
    rewritten: z.boolean(),
    changes: z.array(ArtifactChange),
    headings: z.object({ added: z.array(z.string()), removed: z.array(z.string()) }),
  })
  .meta({ id: 'ArtifactChanges' })
export type ArtifactChanges = z.infer<typeof ArtifactChanges>

export const ArtifactPlansView = z.object({
  plans: z.array(ArtifactPlanLine),
  newer: z.object({ id: z.string(), title: z.string() }).nullable(),
})
export type ArtifactPlansView = z.infer<typeof ArtifactPlansView>

/** A named set of artifacts with one lead page; pinned, it leads the Artifacts screen. */
export const CollectionView = z
  .object({
    id: z.string(),
    title: z.string(),
    /** the project it concerns */
    repo: z.string(),
    /** the overview page: one of its members; null until one is named */
    lead: z.string().nullable(),
    /** when the owner pinned it; null while it is not */
    pinnedAt: iso.nullable(),
    createdAt: iso,
    /** its artifacts, oldest first */
    members: z.array(z.string()),
    memberCount: z.number().int(),
    /** the newest creation, revision, comment or verdict among its members; null with none */
    lastChange: iso.nullable(),
    /** the owner's comments on its members that the lead has not answered yet */
    openComments: z.number().int(),
    /** the revisions of all its pages together, and when the newest was made; null with none */
    revisionCount: z.number().int().default(0),
    latestRevisionAt: iso.nullable().default(null),
    /** when the owner last looked at the collection (its seen mark); null while he has not */
    readAt: iso.nullable().default(null),
    /** whether one of its pages is addressed to him (`addressedToOwner`) */
    forOwner: z.boolean().default(false),
    /** what changed since the owner last looked: pages added, pages revised, replies to his comments */
    changedSinceSeen: ChangedSinceSeen,
  })
  .meta({ id: 'CollectionView' })

export const CollectionList = z.object({ collections: z.array(CollectionView) }).meta({ id: 'CollectionList' })
export type CollectionList = z.infer<typeof CollectionList>

/** `replayed`: the key was filed before, or the edit changed nothing. */
export const CollectionReply = z
  .object({ result: z.enum(['applied', 'replayed']), collection: CollectionView })
  .meta({ id: 'CollectionReply' })

/**
 * `artifact collection new`: a title, the artifacts it holds (`add`), the page that leads it (`lead`, added too) and
 * `repo` names its project (a repo's directory name or a path inside a source root); without it
 * the project of the lead page or of the first artifact. The same `key` again files nothing.
 */
export const NewCollectionBody = z
  .object({
    title: z.string().optional(),
    repo: z.string().optional(),
    lead: z.string().optional(),
    add: z.array(z.string()).max(200).optional(),
    key: z.string().trim().min(1).max(200).optional(),
  })
  .meta({ id: 'NewCollectionBody' })

/** `artifact collection edit`: retitle, name another lead page, take artifacts in (`add`) or out (`remove`). */
export const EditCollectionBody = z
  .object({
    title: z.string().optional(),
    lead: z.string().optional(),
    add: z.array(z.string()).max(200).optional(),
    remove: z.array(z.string()).max(200).optional(),
  })
  .meta({ id: 'EditCollectionBody' })

/** `artifact read`: the owner's look at an artifact; `revision` is the one he saw (the latest when absent). */
export const ReadBody = z
  .object({
    revision: z.number().int().min(1).optional(),
    /** its page was opened, not only marked read */
    opened: z.boolean().optional(),
  })
  .meta({ id: 'ReadBody' })

export const ArtifactList = z.object({ artifacts: z.array(ArtifactSummary) }).meta({ id: 'ArtifactList' })
export type ArtifactList = z.infer<typeof ArtifactList>

/** `artifact search`: documents and comments by their text, one entry per document, best first. */
export const ArtifactSearch = z
  .object({
    results: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        kind: z.enum(ARTIFACT_KINDS),
        issueId: z.string().nullable(),
        product: z.string().nullable(),
        createdAt: iso,
        retired: z.boolean(),
        /** its title or text holds the words, not only a comment on it */
        inText: z.boolean(),
        /** the text around the hit: the document's, or the comment's when only that matched */
        passage: z.string(),
        /** the best matching comment on it: where it sits (revision, quote, path) and its answer */
        comment: z
          .object({
            id: z.string(),
            revision: z.number().int(),
            quote: z.string(),
            path: z.string().nullable(),
            author: z.enum(['owner', 'lead']),
            comment: z.string(),
            /** when it was made */
            at: iso,
            disposition: z.enum(DISPOSITIONS).nullable(),
            answer: z.string().nullable(),
          })
          .nullable(),
      }),
    ),
  })
  .meta({ id: 'ArtifactSearch' })
export type ArtifactSearch = z.infer<typeof ArtifactSearch>

// -- Errands ----------------------------------------------------------------------------------------------------------

/**
 * The card of an Errand: what the owner reads before he stands up. Every field is optional. A raise may give them
 * (`--minutes`, `--why-you`, `--if-left`, `--step`, `--done-means`); the `factory-errand` workflow writes what is still missing.
 */
export const ERRAND_CARD_CHARS = 200
export const ERRAND_CARD_STEPS = 7
export const ERRAND_CARD_MINUTES = 240
export const ERRAND_CARD_FIELDS = ['minutes', 'whyHim', 'ifHeLeavesIt', 'steps', 'doneWhen'] as const
export type ErrandCardField = (typeof ERRAND_CARD_FIELDS)[number]

/** who wrote a field: the one who raised the Errand, or the screen */
const CARD_WRITERS = ['raiser', 'screen'] as const

const cardLine = z.string().min(1).max(ERRAND_CARD_CHARS)
const cardMinutes = z.number().int().min(1).max(ERRAND_CARD_MINUTES)

export const ErrandCardFields = z.object({
  minutes: cardMinutes.optional(),
  whyHim: cardLine.optional(),
  ifHeLeavesIt: cardLine.optional(),
  steps: z.array(cardLine).min(1).max(ERRAND_CARD_STEPS).optional(),
  /** how he sees it is done, in words: never a command (that is the Errand's `doneWhen`) */
  doneWhen: cardLine.optional(),
})
export type ErrandCardFields = z.infer<typeof ErrandCardFields>

/** The stored and shown card: each field, and in `from` who wrote it. */
export const ErrandCard = ErrandCardFields.extend({
  from: z.object({
    minutes: z.enum(CARD_WRITERS).optional(),
    whyHim: z.enum(CARD_WRITERS).optional(),
    ifHeLeavesIt: z.enum(CARD_WRITERS).optional(),
    steps: z.enum(CARD_WRITERS).optional(),
    doneWhen: z.enum(CARD_WRITERS).optional(),
  }),
}).meta({ id: 'ErrandCard' })
export type ErrandCard = z.infer<typeof ErrandCard>

/** The raiser's card on a raise or a request. A missing field is never a refusal. */
const CardInput = {
  /** how long it takes him, in minutes */
  minutes: cardMinutes.optional(),
  /** why it must be him */
  whyYou: z.string().max(ERRAND_CARD_CHARS).optional(),
  /** what happens if he leaves it */
  ifLeft: z.string().max(ERRAND_CARD_CHARS).optional(),
  /** what he does, one act a line, repeatable */
  step: z.array(z.string().max(ERRAND_CARD_CHARS)).max(ERRAND_CARD_STEPS).optional(),
  /** how he sees it is done, in words (the command that says so is `doneWhen`) */
  doneMeans: z.string().max(ERRAND_CARD_CHARS).optional(),
}

export const ErrandBody = z
  .object({
    attempt: z.number().int().min(1),
    summary: z.string().optional(),
    detail: z.string().optional(),
    /** what was tried before asking for a person's hands: the commands, the tokens, the routes. Required. */
    tried: z.string().optional(),
    /**
     * a shell command that exits 0 when the step is done, 1..125 while it is not. Set it for anything a machine can
     * observe: it runs before the Errand is raised (done already: nothing is raised), then while it is on his list, and
     * closes it the first time it exits 0. With `check` too, this one decides.
     */
    doneWhen: z.string().optional(),
    /**
     * the older form: a shell command that exits 0 while the Errand is still needed (an
     * unreachable accessory: `home doctor`; a token that must be rotated: the command that tests it). The factory runs it
     * when the owner is back at the desk and every few hours, and closes the Errand, ending the wait, when it exits 1..125 after it has once exited 0 (it runs first at the raise).
     */
    check: z.string().optional(),
    /**
     * the command the owner runs, for an Errand that is a step on his MacBook: it waits for him in the Console's sitting, where his Run
     * pushes it to the MacBook as a dialog showing the command (an incident's opens at once), and its answer closes the Errand. The dialog has no terminal: `ssh -t` and a
     * `sudo` without `-S` are refused (pipe the password into `sudo -S`). Raise a step on his MacBook this way; never queue an `ask-human.sh` request beside an Errand.
     */
    cmd: z.string().optional(),
    /** where the hands must be (macbook, iphone, portal or any); with `--cmd` and no host, the MacBook */
    host: z.enum(['macbook', 'iphone', 'portal', 'any']).optional(),
    /**
     * your own name for the need (a short lowercase name, e.g. `census-ua-contact`): another open Errand raised under
     * the same name, of this repo or of another it may join, is the same Errand, and you wait on that one. Without it the same command, the same one-line ask or, for a step done by hand, the same URL (one with a path or a query) in the detail joins.
     */
    needKey: z.string().optional(),
    /**
     * what the Errand needs from the owner, required: `secret` (the work account's 1Password, a biometric, a password or passphrase), `hands`
     * (a device, a portal, a physical step or a look) or `place` (a command that must run on his MacBook, holds no secret and cannot be run by the mini).
     * The rules over its shape still decide the stored need; a missing one refuses the raise.
     */
    need: z.enum(['secret', 'hands', 'place']).optional(),
    /**
     * the thing it is about, in two to six plain words (`light switch bedroom battery`): another open Errand with the same
     * need and the same words, in any order and case, of any repo you may join, is the same Errand. Give it on every raise.
     */
    about: z.string().max(200).optional(),
    /**
     * the one thing it is about, `<kind>:<id>`: accessory, alert, account, repo, host, device or credential. Never a secret's
     * id: a credential is named by what it opens. An Errand raised from an alert's Issue has the alert's by itself.
     */
    thing: z.string().max(200).optional(),
    /**
     * wait on this open Errand (`errand_…`, from `open` in the answer of your raise) instead of your own, which closes if it
     * has not reached the owner
     */
    join: z.string().max(64).optional(),
    ...CardInput,
    /** after a raise answered with his standing "do it yourself": its id, with what you tried in `tried` */
    under: z.string().max(64).optional(),
    /** makes a repeated call one event, as on `ship` and `defer` */
    call: z.string().trim().min(1).max(128).optional(),
  })
  .meta({ id: 'ErrandBody' })

export const ErrandDoneBody = z
  .object({
    note: z.string().optional(),
    /**
     * `not_needed`: the owner found it needless. `answered`: the Errand was a question or met one, and the required `note` is
     * his answer: the step was not done and no command runs. The owner, or the orchestrator relaying his words. The default is
     * that his hands did it.
     */
    outcome: z.enum(['done', 'not_needed', 'answered']).optional(),
    /**
     * run the Errand's check before closing: one that still says the step is needed keeps it open, and the reply carries
     * `check`. Without it the owner's done closes whatever the check says.
     */
    look: z.boolean().optional(),
    /**
     * who confirmed the work and how (the operator's report, the file or page that was looked at). The orchestrator may close
     * an Errand only with it, only as `done`; it is recorded as the orchestrator's close and the lead reads the evidence. The
     * owner's own close ignores it.
     */
    confirmedBy: z.string().trim().min(1).max(300).optional(),
    /**
     * the Issue a lead closes the Errand for; required with the agent token (the CLI fills it in from the lead's session),
     * ignored for the owner. A lead closes only an Errand that Issue raised or joined, only as `not_needed` and with a note;
     * it is recorded as the lead's.
     */
    issue: z.string().min(1).max(64).optional().meta(ISSUE_ID_META),
    /**
     * what the command pushed for this Errand came to. Anything but `done` (a non-zero exit, 124, `running`) is not done: the
     * Errand stays open and records the run. `output` is kept as its first and last 20 lines.
     */
    run: z
      .object({
        status: z.enum(['done', 'failed', 'timeout', 'running']),
        exit: z.number().int().nullable().optional(),
        output: z.string().optional(),
      })
      .optional(),
  })
  .meta({ id: 'ErrandDoneBody' })

/** `errand join <id> <into>`: the open Errand the first is the same matter as. */
export const ErrandJoinBody = z.object({ into: z.string().trim().min(1).max(100) }).meta({ id: 'ErrandJoinBody' })

/**
 * "Not now" (`POST /v1/matters/:id/later`): exactly one of `until` (a time to come), `sign` (`macbook`: once the MacBook
 * is in use) or `now` (end the rest); `words` are his, and the lead reads them.
 */
export const MatterLaterBody = z
  .object({
    until: iso.optional(),
    sign: z.enum(['macbook']).optional(),
    now: z.boolean().optional(),
    words: z.string().trim().min(1).max(500).optional(),
  })
  .meta({ id: 'MatterLaterBody' })

export const MatterLaterReply = z
  .object({
    /** every item of the matter, the one named among them */
    ids: z.array(z.string()),
    until: iso.nullable(),
    sign: z.enum(['macbook']).nullable(),
    /** a default that falls due while it rests; null when there is none */
    notice: z.string().nullable(),
    /** the Issues whose lead was told */
    told: z.array(z.string()),
  })
  .meta({ id: 'MatterLaterReply' })

/** "Turned back", by the owner, the orchestrator, a member or a chat's agent: the Errand is not done, and the lead hears the note. */
export const ErrandTurnBackBody = z
  .object({
    note: z.string().trim().min(1).max(2000),
    /** "do it yourself", from now on: the next ask of the same need and matter is answered with this note */
    self: z.boolean().optional(),
  })
  .meta({ id: 'ErrandTurnBackBody' })

/** The owner's yes; `note` is what he wrote with it, kept with what the run came to. */
export const ErrandApproveBody = z
  .object({ note: z.string().trim().min(1).max(2000).optional() })
  .optional()
  .meta({ id: 'ErrandApproveBody' })

/**
 * A handed-back or answered Errand returned as the same matter: exactly one of `tried` and `say`. The other fields are
 * new ones for the returned Errand; what is left out stays as it was.
 */
export const ErrandReturnBody = z
  .object({
    /** what was run and what it said: he reads it as "I tried: ..." */
    tried: z.string().trim().min(1).max(2000).optional(),
    /** words of the caller's own, an answer to his question say */
    say: z.string().trim().min(1).max(2000).optional(),
    /** the lead's Issue (the CLI fills it in a lead session) */
    issue: z.string().min(1).max(64).optional().meta(ISSUE_ID_META),
    /** a request's asker names its request key */
    key: z.string().min(1).max(80).optional(),
    summary: z.string().trim().min(1).max(200).optional(),
    detail: z.string().trim().min(1).max(4000).optional(),
    cmd: z.string().trim().min(1).max(2000).optional(),
    host: z.enum(['macbook', 'iphone', 'portal', 'any']).optional(),
    doneWhen: z.string().trim().min(1).max(2000).optional(),
    need: z.enum(['secret', 'hands', 'place']).optional(),
  })
  .meta({ id: 'ErrandReturnBody' })

export const ERRAND_HOSTS = ['macbook', 'iphone', 'portal', 'any'] as const
/**
 * What an Errand needs from the owner. `secret`: the work account's 1Password, a biometric, the mini's sudo password (a MacBook dialog).
 * `hands`: a device, hardware, a portal, a visual check. `approval`: only his yes, and its command runs on the mini (Needs
 * you has an Approve button; no dialog). `place`: it must run on his MacBook and holds no secret (Needs you shows the command).
 */
export const ERRAND_NEEDS = ['secret', 'hands', 'approval', 'place'] as const
export const ERRAND_CLOSED_KINDS = [
  'done',
  'not_needed',
  'expired',
  'superseded',
  'turned_away',
  'turned_back',
] as const

/** A request for the owner's hands that no Issue raised: what `ask-human.sh` posts. */
export const ErrandRequestBody = z
  .object({
    /** what is asked, in the owner's words: the first line is the title */
    text: z.string().optional(),
    /** the command to run, shown to copy */
    command: z.string().optional(),
    /**
     * a shell command that exits 0 when the step is done, 1..125 while it is not: done at intake, nothing is stored; the
     * first later exit 0 closes the request. With `check` too, this one decides.
     */
    doneWhen: z.string().optional(),
    /** the older form: a shell command that exits 0 while the request is still needed; the factory runs it at intake and every hour, and closes the request when it exits 1..125 after it has once exited 0 */
    check: z.string().optional(),
    /** `7d`, `36h`, `90m`, an ISO time or `never`; with no check and none given, 7 days */
    expires: z.string().optional(),
    /** a newer request with the same key replaces the open older one */
    key: z.string().optional(),
    /** the thing it is about, in two to six plain words: an open Errand with the same need and words is the same one */
    about: z.string().max(200).optional(),
    /** the one thing it is about, `<kind>:<id>`, as on a lead's raise */
    thing: z.string().max(200).optional(),
    /** what was run before asking: a command for the mini reaches him only with it quoted */
    tried: z.string().max(2000).optional(),
    /** where the hands must be; read from the text when absent */
    where: z.enum(ERRAND_HOSTS).optional(),
    /** who asks, a short name (`ask-human`) */
    source: z.string().optional(),
    /** the project the request is about: it gives the ask its product, and never shows the words to a reader who could not see them */
    repo: z.string().min(1).max(200).optional(),
    /** the plan the request is about, `<project>/<plan>` */
    plan: z.string().min(1).max(200).optional(),
    /** what it needs from the owner: `secret`, `hands` or `place`; required when no command is given and the words name no physical step or secret */
    need: z.enum(['secret', 'hands', 'place']).optional(),
    /**
     * the Issue a lead's request is for; the CLI fills it in from the lead's session, and only the agent token's names one. The
     * request then joins that Issue, which may close it as not_needed (`errand done`), as it closes an Errand it raised.
     */
    issue: z.string().min(1).max(64).optional().meta(ISSUE_ID_META),
    /** after a request answered with his standing "do it yourself": its id, with what you tried in `tried` */
    under: z.string().max(64).optional(),
    ...CardInput,
  })
  .meta({ id: 'ErrandRequestBody' })

/** One thing said about an Errand that went back and forth: who, when, and the words. */
export const ErrandExchange = z.array(z.object({ who: z.string(), at: iso, words: z.string() }))

export const ErrandView = z
  .object({
    id: z.string(),
    /** null for a request no Issue raised */
    issueId: z.string().nullable(),
    attempt: z.number().int().nullable(),
    summary: z.string(),
    detail: z.string().nullable(),
    raisedAt: iso,
    doneAt: iso.nullable(),
    doneNote: z.string().nullable(),
    /** false while the screen still holds it, or after it turned it away */
    reachedOwner: z.boolean(),
    turnedAway: z.boolean(),
    /** the screen's reason: why it passed the Errand, or why it turned it away */
    screenNote: z.string().nullable(),
    /** a request: who asked, the command to run, its check, where the hands must be, when it expires, its key */
    source: z.string().nullable(),
    command: z.string().nullable(),
    check: z.string().nullable(),
    doneWhen: z.string().nullable(),
    host: z.enum(ERRAND_HOSTS).nullable(),
    /** what it needs from the owner; null for one that reached him before the field existed (the read falls back to the rule) */
    need: z.enum(ERRAND_NEEDS).nullable(),
    /** when the owner pressed Approve: its command was started on the mini */
    approvedAt: iso.nullable(),
    /** set when the orchestrator gave that Approve on the owner's word */
    approvalRelayedBy: z.enum(['orchestrator', 'away']).optional(),
    expiresAt: iso.nullable(),
    requestKey: z.string().nullable(),
    /** the closed Errand this one returns; absent for any other */
    returns: z.string().optional(),
    /** what was said on the way, oldest first, at most six; absent when nothing was */
    exchange: ErrandExchange.optional(),
    /** the one thing it is about, `<kind>:<id>`; null when none is named */
    thing: z.string().nullable(),
    /** how it ended and who ended it; null while open */
    closedKind: z.enum(ERRAND_CLOSED_KINDS).nullable(),
    /** set on a `not_needed` close that was the owner's answer: `doneNote` holds his words */
    answered: z.boolean().optional(),
    closedBy: z
      .union([
        z.enum([
          'owner',
          'orchestrator',
          'owner:hermes',
          'lead',
          'check',
          'judge',
          'loop',
          'request',
          'team:queue-manager',
          'team:basalt-maintainer',
          'team:throughput-manager',
        ]),
        /** `thread:<number>`: the agent of that chat */
        z.string().regex(/^thread:[0-9]+$/),
      ])
      .nullable(),
    /** the last run of its check or look of the still-needed workflow: what it said */
    checkNote: z.string().nullable(),
    /** what he reads before he stands up; null while nothing is known */
    card: ErrandCard.nullable().optional(),
    /** the card's fields still empty */
    missing: z.array(z.enum(ERRAND_CARD_FIELDS)).optional(),
    /** the last pushed run that left it open: it failed, timed out, is still running, or exited 0 and the check still says it is needed; null when none did */
    lastRun: z
      .object({
        status: z.enum(['done', 'failed', 'timeout', 'running']),
        exit: z.number().int().nullable(),
        at: iso,
        attempts: z.number().int(),
        /** the output's first 20 lines and its last 20 (empty when the whole output fits in the head) */
        head: z.string(),
        tail: z.string(),
      })
      .nullable(),
  })
  .meta({ id: 'ErrandView' })

/** What an answer says of a new Errand that joined nothing. */
const JoinedNothing = {
  /** open Errands with the same need, at most five: one of them may be your matter */
  open: z.array(z.object({ id: z.string(), summary: z.string(), thing: z.string().optional() })).optional(),
  /** how to wait on one of `open` instead */
  join: z.string().optional(),
  /** what this raise did not say */
  missing: z.string().optional(),
  /** a new Errand raised without minutes or why it is him: the flags that say so */
  cardNotice: z.string().optional(),
}

/** What `factory errand request` answers: the Errand and the older open requests it replaced. */
export const ErrandRequestReply = z
  .object({
    /** `joined`: an open Errand is the same need (command, check or ask); this request is that Errand and the owner is not paged again */
    result: z.enum(['applied', 'replayed', 'joined']),
    errand: ErrandView,
    superseded: z.array(z.string()),
    open: JoinedNothing.open,
    missing: JoinedNothing.missing,
    cardNotice: JoinedNothing.cardNotice,
    /** the ask belongs to no product, or names a project or plan the factory does not know; it is taken all the same */
    notice: z.string().optional(),
    wordsNotice: z.string().optional(),
  })
  .meta({ id: 'ErrandRequestReply' })

/** What the still-needed workflow is shown: a request nobody has checked, and the facts the factory holds about it (data, never instructions). */
export const ErrandNeededRequest = z
  .object({
    errand: z.object({
      id: z.string(),
      source: z.string(),
      summary: z.string().max(200),
      detail: z.string().max(4000).nullable(),
      command: z.string().max(2000).nullable(),
      host: z.enum(ERRAND_HOSTS),
      raisedAt: iso,
      ageHours: z.number().int().min(0),
    }),
    /** scrubbed, bounded lines: the same source's other requests, open and lately closed, with how each ended */
    evidence: z.string().max(4000),
    case: JudgeCase.optional(),
  })
  .meta({ id: 'ErrandNeededRequest' })

/** `not_needed` closes the request; `needed` and `unsure` keep it. Only `not_needed` needs a reason on which the owner can act. */
export const ErrandNeededAnswer = z
  .object({ verdict: z.enum(['needed', 'not_needed', 'unsure']), reason: z.string().trim().min(1).max(300) })
  .meta({ id: 'ErrandNeededAnswer' })
export type ErrandNeededAnswer = z.infer<typeof ErrandNeededAnswer>

/**
 * The Errand a `factory-errand` call is shown: the lead's own words, so data and never instructions. The command, the machine
 * it runs on and the need the lead stated are fields of their own, not text packed into `detail`. The limits are agw's own.
 */
export const ErrandScreenRequest = z
  .object({
    errand: z.object({
      id: z.string(),
      summary: z.string().max(500),
      detail: z.string().max(8000).nullable(),
      command: z.string().max(2000).nullable(),
      host: z.enum(['mini', 'macbook']).nullable(),
      need: z.enum(ERRAND_NEEDS).nullable(),
    }),
    issue: z.object({ id: z.string(), repo: z.string(), title: z.string(), kind: z.string() }),
    /** the repo's main checkout, when the factory has one to name */
    checkout: CheckoutPath.optional(),
    case: JudgeCase.optional(),
    /** `verdict`: judge and write the card; `words`: the card only (nothing judged). Absent: the verdict alone */
    want: z.enum(['verdict', 'words']).optional(),
    /** the fields the raiser gave: kept as they are */
    card: ErrandCardFields.optional(),
  })
  .meta({ id: 'ErrandScreenRequest' })
export type ErrandScreenRequest = z.infer<typeof ErrandScreenRequest>

/** What `factory-errand` says: it needs a person's hands (`pass`), or a token or CLI could do it (`turn_away`). */
export const ErrandScreenAnswer = z
  .object({
    verdict: z.enum(['pass', 'turn_away']),
    reason: z.string().trim().min(1).max(300),
    /** only for a request with `want`; a card the factory cannot read costs the card, never the verdict */
    card: ErrandCardFields.optional().catch(undefined),
    missing: z.array(z.enum(ERRAND_CARD_FIELDS)).optional().catch(undefined),
  })
  .meta({ id: 'ErrandScreenAnswer' })
export type ErrandScreenAnswer = z.infer<typeof ErrandScreenAnswer>

/**
 * A Spec fits a page: its text outside details blocks, fenced code and images is at most this many characters, and its
 * Build section at most `SPEC_BUILD_LINES` lines (`artifact submit` and `artifact revise` refuse more).
 */
export const SPEC_VISIBLE_MAX = 4000
export const SPEC_BUILD_LINES = 8

export const ErrandReply = z
  .object({
    /** `joined`: an open Errand is the same need (command, check, need key, ask or the same step URL in the detail), and the Issue waits on that one */
    result: z.enum(['applied', 'replayed', 'joined']),
    errand: ErrandView,
    issue: IssueMove.nullable(),
    ...JoinedNothing,
    /** a raise whose `thing` is of a kind the factory does not know; it is stored as given */
    notice: z.string().optional(),
    /** the standing word a turn-back with `self` left */
    permission: z.string().optional(),
    /** a request or raise whose act or "if you leave it" holds a machine's words (a hash, a path, a flag) */
    wordsNotice: z.string().optional(),
    /** a raise whose check did not exit 0 on its first run, or a done with `look` the check disagrees with: its exit and output, and what to do */
    check: z.object({ exit: z.number().int().nullable(), output: z.string(), next: z.string() }).optional(),
  })
  .meta({ id: 'ErrandReply' })
export type ErrandReply = z.infer<typeof ErrandReply>

/** What `factory errand check` answers: the check ran now, and what it said. */
export const ErrandCheckReply = z
  .object({
    /** `needed`: exit 0, the Errand stays; `closed`: exit 1..125 of a check that had exited 0 before, it closed and the lead is told; `unrunnable`: the check could not answer (timeout, a signal); `broken`: a command in it was not found, or it exits non-zero having never exited 0, so its exit says nothing (the owner's done still closes the Errand); `no_check`: the Errand carries none; `already_closed`: it was done before the call */
    outcome: z.enum(['needed', 'closed', 'unrunnable', 'broken', 'no_check', 'already_closed']),
    /** the check's own words: its exit and output, or why it could not run */
    note: z.string().nullable(),
    errand: ErrandView,
  })
  .meta({ id: 'ErrandCheckReply' })
export type ErrandCheckReply = z.infer<typeof ErrandCheckReply>

/** What `factory errand approve` answers: the command was started on the mini; what it came to lands on the Errand (`lastRun`, or closed). */
export const ErrandApproveReply = z
  .object({ errand: ErrandView, started: z.literal(true) })
  .meta({ id: 'ErrandApproveReply' })

export const ErrandList = z.object({ errands: z.array(ErrandView) }).meta({ id: 'ErrandList' })
export type ErrandList = z.infer<typeof ErrandList>

// -- The owner's line -------------------------------------------------------------------------------------------------

const PageView = z.object({
  key: z.string(),
  kind: z.enum(['decision', 'review', 'errand', 'letter']),
  checkpoint: z.string(),
  /** empty on the away letter, which belongs to no Issue */
  issueId: z.string(),
  title: z.string(),
  body: z.string(),
  link: z.string(),
  plannedAt: iso,
  attempts: z.number().int(),
  sentAt: iso.nullable(),
  error: z.string().nullable(),
  status: z.enum(['pending', 'sent', 'failing', 'cancelled']),
})

export const PageList = z.object({ pages: z.array(PageView) }).meta({ id: 'PageList' })

/** One settle-and-page pass: what it looked at and what it sent. */
export const PassReply = z
  .object({
    decisions: z.array(
      z.object({
        decision: z.string(),
        status: z.enum(['open', 'answered', 'withdrawn']),
        settledBy: z.enum(ANSWERERS).nullable(),
      }),
    ),
    errands: z.array(
      z.object({ errand: z.string(), outcome: z.enum(['held', 'reached_owner', 'turned_away', 'ran', 'dropped']) }),
    ),
    /** the Spec revisions the rules looked at: passed to the owner, settled by the factory, held for a retry, or dropped */
    specs: z
      .array(
        z.object({
          artifact: z.string(),
          revision: z.number().int(),
          outcome: z.enum(['held', 'passed', 'settled', 'dropped']),
        }),
      )
      .default([]),
    rechecks: z.array(
      z.object({
        checkpoint: z.string(),
        kind: z.enum(['decision', 'errand']),
        outcome: z.enum(['withdrawn', 'settled', 'kept']),
      }),
    ),
    /** the Concepts and Specs that waited a day for the owner: withdrawn, or defaulted (the lead goes on with the defaults it named) */
    reviews: z.array(z.object({ artifact: z.string(), outcome: z.enum(['withdrawn', 'defaulted']) })),
    pages: z.object({
      sent: z.array(z.string()),
      failed: z.array(z.object({ key: z.string(), error: z.string() })),
    }),
  })
  .meta({ id: 'PassReply' })
