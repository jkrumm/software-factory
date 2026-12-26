import {
  DECISION_LIMITS,
  EXHIBIT_KINDS,
  DECISION_CLASSES,
  RETIRED_DECISION_CLASSES,
  type DecisionClass,
  type StoredDecisionClass,
  type Exhibit,
} from '@software-factory/contract'
import type { Id } from '../../kernel/ids.ts'
import type { MissingFields } from '../../kernel/missing-fields.ts'
import { err, ok, type Result } from '../../kernel/result.ts'
import { scrub } from '../../kernel/scrub.ts'

export { scrub }

export type DecisionId = Id<'decision'>

/**
 * The steps of answering a Decision, in the order they are tried (`docs/architecture.md` §Loops and agw). `policy` and
 * `judge` are history: no step of those names runs any more, but stored rows (and the database constraints) still hold them.
 */
export const STEPS = ['policy', 'judge', 'default', 'owner'] as const
export type StepName = (typeof STEPS)[number]

/** Who answered a Decision: a step, the orchestrator answering for the owner (never a step of its own), or a standing word of his (`permission`). */
export const ANSWERERS = [...STEPS, 'orchestrator', 'owner:hermes', 'permission'] as const
export type Answerer = (typeof ANSWERERS)[number]

/** What one option leads to and costs, and whether it can be taken back. A default is only ever a reversible option. */
export interface DecisionOption {
  label: string
  /** what gets built if it is chosen; null on a Decision asked before the form had it */
  leadsTo: string | null
  reversible: boolean
  /** what changing it later costs */
  cost: string
}

/** What happens with no answer. `default` is an option's label, taken after `waitMinutes`; both or neither. */
export interface NoAnswer {
  consequence: string
  default: string | null
  waitMinutes: number | null
}

/**
 * The Decision as the lead writes it: a class, one question, two to four options, one optional exhibit, and the Spec behind it
 * (`docs/language.md`, Decision). `class` and `whyYours` are null only on a Decision asked before they existed.
 */
export interface DecisionForm {
  class: StoredDecisionClass | null
  whyYours: string | null
  question: string
  recommendation: string
  checked: string
  options: DecisionOption[]
  exhibit: Exhibit | null
  /** the Spec the question belongs to */
  artifact: string | null
  noAnswer: NoAnswer
}

const L = DECISION_LIMITS
/** A default waits a day at most: a longer wait is read as this one. */
const MAX_WAIT_MINUTES = 24 * 60

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

const classList = DECISION_CLASSES.join(' | ')

/** The distinct node ids of a Mermaid figure: what `diagramNodes` limits. Header, style and comment lines name none. */
export function mermaidNodes(source: string): number {
  const ids = new Set<string>()
  const edge = /\s*(?:<?-->?|<?==+>?|-\.+->?|--[^\s>|-][^>|]*?-+>?)\s*(?:\|[^|]*\|)?\s*/
  for (const raw of source.split(/\r?\n|;/)) {
    const line = raw.trim()
    if (
      line === '' ||
      /^(%%|flowchart\b|graph\b|stateDiagram|sequenceDiagram|classDiagram|erDiagram|subgraph\b|end$|direction\b|style\b|classDef\b|class\b|linkStyle\b|title\b)/i.test(
        line,
      )
    ) {
      const participant = /^(?:participant|actor)\s+([A-Za-z_][\w-]*)/i.exec(line)
      if (participant?.[1]) ids.add(participant[1])
      continue
    }
    for (const segment of line.split(edge)) {
      for (const part of segment.split('&')) {
        const id = /^\s*([A-Za-z_][\w-]*)/.exec(part)?.[1]
        if (id) ids.add(id)
      }
    }
  }
  return ids.size
}

type Problems = (problem: string) => void

/** A text of at most `max` characters on one line, or null (the problem is reported by name). */
function bounded(
  problem: Problems,
  name: string,
  value: unknown,
  max: number,
  opts: { oneLine?: boolean } = {},
): string {
  const found = text(value)
  if (found === null) {
    problem(name)
    return ''
  }
  if (found.length > max) problem(`${name} (${found.length} characters: at most ${max})`)
  else if (opts.oneLine && /\r|\n/.test(found)) problem(`${name} (one line, not several)`)
  return found
}

/**
 * The exhibit of a form: absent, or one object whose kind says how the change is shown, held to the limits of its kind. Every
 * violation is named at once, by its path (`exhibit.today[1]`).
 */
function readExhibit(
  problem: Problems,
  raw: unknown,
  context: { labels: readonly string[]; artifact: string | null },
): Exhibit | null {
  if (raw === undefined || raw === null) return null
  if (!isRecord(raw)) {
    problem('exhibit (a JSON object with a kind)')
    return null
  }
  const kind = raw.kind
  const strings = (name: string, value: unknown, min: number, max: number, each: number): string[] => {
    const list = Array.isArray(value) ? value : []
    if (list.length < min || list.length > max)
      problem(`${name} (${min === max ? min : `${min} to ${max}`} lines, got ${list.length})`)
    return list.slice(0, max).map((line, i) => bounded(problem, `${name}[${i}]`, line, each))
  }
  const optionOf = (name: string, value: unknown): string => {
    const label = text(value)
    if (label === null || !context.labels.some((candidate) => candidate.toLowerCase() === label.toLowerCase())) {
      problem(`${name} (not one of the options: ${context.labels.join(' | ')})`)
      return label ?? ''
    }
    return context.labels.find((candidate) => candidate.toLowerCase() === label.toLowerCase()) ?? label
  }
  const everyOption = (name: string, used: readonly string[]) => {
    const missing = context.labels.filter((label) => !used.includes(label))
    if (used.length !== new Set(used).size || missing.length > 0)
      problem(`${name} (one for each option, once: missing ${missing.join(' | ') || 'none, one is repeated'})`)
  }

  switch (kind) {
    case 'before_after':
      return {
        kind,
        today: strings('exhibit.today', raw.today, 1, L.exhibitLines, L.exhibitLine),
        after: strings('exhibit.after', raw.after, 1, L.exhibitLines, L.exhibitLine),
      }
    case 'pictures': {
      if (context.artifact === null) problem('exhibit.pictures (needs --artifact: the Spec the pictures are from)')
      const list = Array.isArray(raw.pictures) ? raw.pictures : []
      const pictures = list.map((entry, i) => {
        const item = isRecord(entry) ? entry : {}
        const image = bounded(problem, `exhibit.pictures[${i}].image`, item.image, 2000)
        if (image !== '' && !/^https:\/\/\S+$/.test(image))
          problem(`exhibit.pictures[${i}].image (an https link, as written in the Spec)`)
        return { option: optionOf(`exhibit.pictures[${i}].option`, item.option), image }
      })
      everyOption(
        'exhibit.pictures',
        pictures.map((picture) => picture.option),
      )
      return { kind, pictures }
    }
    case 'diagram': {
      const caption = bounded(problem, 'exhibit.caption', raw.caption, L.exhibitLine, { oneLine: true })
      const mermaid = bounded(problem, 'exhibit.mermaid', raw.mermaid, L.diagramChars)
      const nodes = mermaidNodes(mermaid)
      if (nodes > L.diagramNodes) problem(`exhibit.mermaid (${nodes} nodes: at most ${L.diagramNodes})`)
      return { kind, caption, mermaid }
    }
    case 'table': {
      const criteria = strings('exhibit.criteria', raw.criteria, 1, L.tableCriteria, L.tableCriterion)
      const list = Array.isArray(raw.rows) ? raw.rows : []
      const rows = list.map((entry, i) => {
        const item = isRecord(entry) ? entry : {}
        const cells = Array.isArray(item.cells) ? item.cells : []
        if (cells.length !== criteria.length)
          problem(`exhibit.rows[${i}].cells (one per criterion: ${criteria.length}, got ${cells.length})`)
        return {
          option: optionOf(`exhibit.rows[${i}].option`, item.option),
          cells: cells
            .slice(0, L.tableCriteria)
            .map((cell, j) => bounded(problem, `exhibit.rows[${i}].cells[${j}]`, cell, L.tableCell)),
        }
      })
      everyOption(
        'exhibit.rows',
        rows.map((row) => row.option),
      )
      return { kind, criteria, rows }
    }
    case 'numbers': {
      const list = Array.isArray(raw.figures) ? raw.figures : []
      if (list.length < 1 || list.length > L.figures) problem(`exhibit.figures (1 to ${L.figures}, got ${list.length})`)
      const figures = list.slice(0, L.figures).map((entry, i) => {
        const item = isRecord(entry) ? entry : {}
        return {
          label: bounded(problem, `exhibit.figures[${i}].label`, item.label, L.figureLabel),
          value: bounded(problem, `exhibit.figures[${i}].value`, item.value, L.figureValue),
          unit: bounded(problem, `exhibit.figures[${i}].unit`, item.unit, L.figureUnit),
        }
      })
      return { kind, figures }
    }
    default:
      problem(`exhibit.kind (one of ${EXHIBIT_KINDS.join(' | ')}; prose is not an exhibit)`)
      return null
  }
}

/**
 * What a lead is told when its ask is not the owner's: no class, or a retired one. Null for any other class, which
 * `readDecisionForm` reads or refuses.
 */
export function yoursSay(raw: unknown): string | null {
  const claimed = isRecord(raw) ? text(raw.class) : null
  if (claimed !== null && !(RETIRED_DECISION_CLASSES as readonly string[]).includes(claimed)) return null
  return 'Decide it yourself: take the option a revert undoes, and write "Decided: <choice>. Revert: <how>" into the pull request description. An act of his hands is `factory errand raise`.'
}

/** Product names that are camelCase or PascalCase and still words he reads. */
const KNOWN_NAMES: ReadonlySet<string> = new Set([
  'iPhone',
  'iPad',
  'iPadOS',
  'iOS',
  'macOS',
  'tvOS',
  'watchOS',
  'iCloud',
  'GitHub',
  'GitLab',
  'JavaScript',
  'TypeScript',
  'PostgreSQL',
  'YouTube',
  'LinkedIn',
  'OpenAI',
  'MacBook',
  'TestFlight',
])

/** A path: a start of `/`, `~/` or `./`, or a word with a slash and a file extension. */
const PATH_IN_WORDS = /(?:^|\s)(?:\/|~\/|\.\/)\S|\S*\/\S*\.[A-Za-z][A-Za-z0-9]{0,5}\b/

/** The humps of a word: capitals at its start or after a lowercase letter or digit (`focusNotObscured` has 2, `iPhone` 1). */
const humps = (word: string) => (word.match(/(?:^|[a-z0-9])[A-Z]/g) ?? []).length

/** Refuses what he cannot read: a backtick, a path, a code name of two humps. He reads what he sees, not the code. */
function codeNameIn(problem: Problems, name: string, words: string): void {
  const said = 'say what he sees, or show it in an exhibit'
  if (words.includes('`')) problem(`${name} (holds a backtick: ${said})`)
  const path = PATH_IN_WORDS.exec(words)?.[0].trim()
  if (path !== undefined) problem(`${name} (holds the path ${path}: ${said})`)
  const code = (words.match(/[A-Za-z][A-Za-z0-9]*/g) ?? []).find((word) => humps(word) >= 2 && !KNOWN_NAMES.has(word))
  if (code !== undefined) problem(`${name} (holds the code name ${code}: ${said})`)
}

/**
 * Reads a Decision form. A form that breaks a rule is refused with every violation named, so the lead fixes it in one go:
 * `class`, `options[1].leadsTo`, `exhibit.today[0]`, `noAnswer.consequence`.
 */
export function readDecisionForm(raw: unknown): Result<DecisionForm, MissingFields> {
  const problems: string[] = []
  const problem: Problems = (name) => problems.push(name)
  const body = isRecord(raw) ? raw : {}

  let decisionClass: DecisionClass | null = null
  const rawClass = text(body.class)
  if (rawClass !== null && (DECISION_CLASSES as readonly string[]).includes(rawClass)) {
    decisionClass = rawClass as DecisionClass
  } else {
    problem(
      `class (one of ${classList}${rawClass !== null ? `; "${rawClass}" is none` : ''}). A choice in none of these classes is yours: ask with no --class, or just decide it (the order "Decide and note it" of your brief)`,
    )
  }
  const whyYours = bounded(problem, 'whyYours', body.whyYours, L.whyYours, { oneLine: true })

  const question = bounded(problem, 'question', body.question, L.question, { oneLine: true })
  if (question !== '' && !question.endsWith('?')) problem('question (one sentence that ends in a question mark)')
  codeNameIn(problem, 'question', question)
  const recommendation = bounded(problem, 'recommendation', body.recommendation, L.label)
  const checked = checkedOf(problem, body.checked)

  const options: DecisionOption[] = []
  const rawOptions = Array.isArray(body.options) ? body.options : []
  const [lo, hi] = [L.optionsMin, L.optionsMax]
  if (rawOptions.length < lo) problem(`options (at least ${lo})`)
  if (rawOptions.length > hi) problem(`options (at most ${hi}, got ${rawOptions.length})`)
  for (const [i, rawOption] of rawOptions.slice(0, hi).entries()) {
    const option = isRecord(rawOption) ? rawOption : {}
    const label = bounded(problem, `options[${i}].label`, option.label, L.label, { oneLine: true })
    codeNameIn(problem, `options[${i}].label`, label)
    const cost = bounded(problem, `options[${i}].cost`, option.cost, L.cost)
    const leadsTo = bounded(problem, `options[${i}].leadsTo`, option.leadsTo, L.leadsTo)
    if (typeof option.reversible !== 'boolean') problem(`options[${i}].reversible`)
    options.push({ label, leadsTo, cost, reversible: option.reversible === true })
  }
  const labels = options.map((option) => option.label.toLowerCase()).filter(Boolean)
  if (new Set(labels).size !== labels.length) problem('options (two have the same label)')

  const find = (label: string) => options.find((option) => option.label.toLowerCase() === label.toLowerCase())
  const recommended = find(recommendation)
  const labelList =
    labels.length > 0
      ? `the options are: ${options
          .map((option) => option.label)
          .filter(Boolean)
          .join(' | ')}`
      : 'no option has a label yet'
  if (recommendation !== '' && !recommended) {
    problem(
      `recommendation (not one of the options: it is the label of one, exactly as in options and case ignored, not a sentence about it; ${labelList})`,
    )
  }

  const artifact = text(body.artifact)
  const exhibit = readExhibit(problem, body.exhibit, { labels: options.map((option) => option.label), artifact })

  const rawNo = isRecord(body.noAnswer) ? body.noAnswer : {}
  const consequence = bounded(problem, 'noAnswer.consequence', rawNo.consequence, L.text)
  const fallback = text(rawNo.default)
  let waitMinutes: number | null = null
  if (rawNo.waitMinutes !== undefined && rawNo.waitMinutes !== null) {
    const wait = rawNo.waitMinutes
    if (typeof wait !== 'number' || !Number.isInteger(wait) || wait < 1) {
      problem(
        `noAnswer.waitMinutes (a whole number from 1; more than ${MAX_WAIT_MINUTES} is read as ${MAX_WAIT_MINUTES})`,
      )
    } else waitMinutes = Math.min(wait, MAX_WAIT_MINUTES)
  }
  let chosen: string | null = null
  if ((decisionClass === 'people' || decisionClass === 'security') && (fallback !== null || waitMinutes !== null)) {
    problem(
      'noAnswer.default (a Decision of class people or security takes no default: it waits for his answer and stands on Needs you and in the first line of the daily letter)',
    )
  } else if (fallback !== null) {
    const option = find(fallback)
    if (!option) problem(`noAnswer.default (not one of the options: it is the label of a reversible one, ${labelList})`)
    else if (!option.reversible)
      problem(`noAnswer.default (${option.label} is not reversible: only a reversible option is a default)`)
    else chosen = option.label
    if (waitMinutes === null) problem('noAnswer.waitMinutes (a default needs the wait before it is taken)')
  } else if (waitMinutes !== null) {
    problem('noAnswer.default (a wait names the option taken when it ends)')
  }

  if (problems.length > 0) {
    return err({
      kind: 'missing_field',
      fields: problems,
      detail: `a Decision needs: ${problems.join('; ')}. Nothing was raised: ask again with every field.${
        problems.some((p) => p.startsWith('recommendation'))
          ? ` --recommendation is the label of one option, exactly as in --options and case ignored (--recommendation "<label>"), not a sentence about it.`
          : ''
      }`,
    })
  }
  return ok({
    class: decisionClass,
    whyYours: whyYours === '' ? null : whyYours,
    question,
    recommendation: recommended?.label ?? recommendation,
    checked,
    options,
    exhibit,
    artifact,
    noAnswer: { consequence, default: chosen, waitMinutes },
  })
}

/** `checked`: at most three lines of 160 characters; a blank line is no line. */
function checkedOf(problem: Problems, value: unknown): string {
  const found = text(value)
  if (found === null) {
    problem('checked')
    return ''
  }
  const lines = found.split(/\r?\n/).filter((line) => line.trim() !== '')
  if (lines.length > L.checkedLines) problem(`checked (${lines.length} lines: at most ${L.checkedLines})`)
  for (const [i, line] of lines.entries()) {
    if (line.length > L.checkedLine)
      problem(`checked line ${i + 1} (${line.length} characters: at most ${L.checkedLine})`)
  }
  return lines.join('\n')
}

/**
 * Labels that are no choice: "keep waiting", "wait for review", "do nothing", "hold", "park until the release", "close and refile", "drop it". A label that goes on to a plan
 * ("Wait for Issue 12 to land, then ship", "Hold the release and ship the hotfix instead") is not matched.
 */
const NO_OP_LABELS: readonly RegExp[] = [
  /^(?:keep|continue|stay|remain|just|simply)\b.{0,12}\b(?:waiting|wait|blocked|paused|parked)\b/i,
  /^(?:wait(?:ing)?|do(?:ing)? nothing|no[- ]?op|no action|nothing|hold|leave (?:it )?(?:as is|open|alone))\b[^,;:]{0,30}$/i,
  /^park(?:ed)?(?: it| this| the issue)?(?: (?:until|till)\b[^,;:]*)?$/i,
  /^(?:close(?: (?:it|this|the issue))? as dropped(?: and (?:re-?file|file again|refile)(?: (?:it|this|the issue))?)?|close(?: (?:it|this|the issue))? and (?:re-?file|file again|refile)(?: (?:it|this|the issue))?|drop (?:it|this|the issue))$/i,
]

/**
 * A Decision whose recommendation or default is to keep waiting is no choice for the owner: what it waits for is a human
 * chore (approve a PR, rotate a key, click in a UI), and a chore is an Errand (`factory errand raise`). Refused at ask time
 * with the pointer; null when the form has a real option to recommend.
 */
export function refuseNoOpDefault(form: DecisionForm): string | null {
  const named = [form.recommendation, form.noAnswer.default].filter((label): label is string => label !== null)
  const offender = named.find((label) => NO_OP_LABELS.some((pattern) => pattern.test(label.trim())))
  if (offender === undefined) return null
  return `a Decision is a choice, and "${offender}" is none: waiting never resolves it, and a drop is closed by the lead (\`factory issue close <id> --outcome dropped\`), not asked. If the only real answer is a person's chore (approve a PR, rotate a key, click in a UI), raise an Errand with \`factory errand raise <id> --attempt <n> --summary "..." --detail "..." --tried "..."\`; an awaited event that is nobody's chore here (another repo's change, a release) is \`factory issue defer <id> --until <when to look again>\`; otherwise recommend an option that moves the work. Nothing was raised.`
}

/** What every note about a default says, and `issue ask` says in its help. */
export const NOT_HIS_CHOICE = 'He has not chosen this. Never write that he did.'

/**
 * The recommendation taken at the ask itself: class direction or irreversible with a recommended option a revert undoes.
 * Null when the lead holds the work (`--hold`), and for every other class or an option that cannot be taken back.
 */
export function settlesAtOnce(form: DecisionForm, hold: string | null): string | null {
  if (hold !== null || (form.class !== 'direction' && form.class !== 'irreversible')) return null
  const option = form.options.find((candidate) => candidate.label === form.recommendation)
  return option?.reversible ? option.label : null
}

/** The option taken when the wait has run out with no answer; null while it runs, and for a Decision with no default. */
export function defaultDue(form: Pick<DecisionForm, 'noAnswer'>, askedAt: Date, now: Date): string | null {
  const { default: label, waitMinutes } = form.noAnswer
  if (label === null || waitMinutes === null) return null
  return now.getTime() >= askedAt.getTime() + waitMinutes * 60_000 ? label : null
}

/** While the owner is away, a look Decision nobody answered this long takes its recommendation. */
const AWAY_LOOK_WAIT_MS = 24 * 60 * 60_000

/**
 * The recommendation taken while the owner is away: a Decision of class look, with no default of its own, whose recommendation
 * is a reversible option and which has been open for 24 hours. Null otherwise: every other class parks for him.
 */
export function awayLookDue(form: DecisionForm, askedAt: Date, now: Date): string | null {
  if (form.class !== 'look' || form.noAnswer.default !== null) return null
  if (now.getTime() < askedAt.getTime() + AWAY_LOOK_WAIT_MS) return null
  const option = form.options.find((candidate) => candidate.label === form.recommendation)
  return option?.reversible ? option.label : null
}

/** When the default is taken; null for a Decision with none. Derived from the fact that it was asked. */
export function defaultAt(form: Pick<DecisionForm, 'noAnswer'>, askedAt: Date): Date | null {
  const { default: label, waitMinutes } = form.noAnswer
  return label === null || waitMinutes === null ? null : new Date(askedAt.getTime() + waitMinutes * 60_000)
}
