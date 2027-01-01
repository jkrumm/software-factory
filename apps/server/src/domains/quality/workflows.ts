import type { AcceptanceEvidence } from './evidence.ts'

/** A workflow file of a repo: the one place GitHub Actions reads a workflow from. */
const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/

/** One Actions run as GitHub lists it for a commit: the workflow's file, how the run ended, the commit it ran for. */
export interface WorkflowRun {
  /** the workflow's file, as `.github/workflows/<name>.yml` */
  path: string
  status: string
  conclusion: string | null
  sha: string
  /** what started it, as GitHub names it (`push`, `pull_request`, `schedule`); absent where unread */
  event?: string
  /** the run's id as GitHub numbers it: a met line names a run by it (`citedRun`); absent where unread */
  id?: number
}

/** The workflow files among `paths`. */
export const workflowFiles = (paths: readonly string[]): string[] => paths.filter((path) => WORKFLOW_FILE.test(path))

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Whether an acceptance line names the workflow: its file name (`demo-apps.yml`) or its stem (`demo-apps`) as a word, so
 * `demo-apps-2` and `my-demo-apps` are other names, and `demo-apps/src` is a directory. A line that names no workflow is
 * not about one.
 */
export function namesWorkflow(text: string, path: string): boolean {
  const file = path.slice(path.lastIndexOf('/') + 1)
  const stem = file.replace(/\.ya?ml$/, '')
  return new RegExp(`(?<![\\w.-])(?:${escaped(file)}(?![\\w-])|${escaped(stem)}(?![\\w/-]))`, 'i').test(text)
}

const MAX_STATEMENT_CHARS = 500
const LINT_VERDICT = /(?<![\w.-])(?:action|yaml)?lint\s+(?:passes|passed|clean)(?![\w-])/gi

/** A word that says the workflow ran or what it did: green, a run, a pass, a deploy, a trigger. */
const RUN_CLAIM =
  /(?<![\w.-])(?:runs?|ran|running|green|succe(?:ss|ed|eds|ssful|ssfully)|succeeds|pass(?:es|ed|ing)?|finish(?:es|ed)?|deploy(?:s|ed|ing)?|completes?|completed|triggers?|triggered|fires?|executes?|executed)(?![\w-])/i

/** A word that says how a workflow file was checked without running it: a linter, a grep, a pin, a file read. */
const STATIC_CHECK =
  /(?<![\w.-])(?:actionlint|yamllint|lint|rg|grep|git (?:show|diff|grep|log|cat-file)|cat|pins?|pinned|sha|sha-?pins?|parses|schema|validates?|validated|files?|diff)(?![\w-])/i

/**
 * Whether a line is a static check of a workflow file (actionlint, a grep, the SHA pins on master, a file read) and claims
 * no run: such a line is proven by its own output, so it needs no run. A line that also says the workflow ran, passed as a
 * run, deployed or is green still does. `workflows` are removed first, so a file named `run.yml` or `publish.yml` is no claim.
 */
export function isStaticCheck(text: string, workflows: readonly string[]): boolean {
  let bare = text
  for (const path of workflows) {
    const file = path.slice(path.lastIndexOf('/') + 1)
    bare = bare.replace(new RegExp(`${escaped(path)}|${escaped(file)}`, 'gi'), ' ')
  }
  // a linter or grep that passes is still a static check: the tool's own verdict is no claim about the workflow's run
  const claim = bare.replace(LINT_VERDICT, ' ')
  return STATIC_CHECK.test(bare) && !RUN_CLAIM.test(claim)
}

const EVENTS: readonly [RegExp, string][] = [
  [/(?<![\w-])push(?:es|ed)?(?![\w-])/i, 'push'],
  [/(?<![\w-])pull[ _-]requests?(?![\w-])/i, 'pull_request'],
  [/(?<![\w-])schedule[sd]?(?![\w-])/i, 'schedule'],
  [/(?<![\w-])(?:workflow[_-])?dispatch(?:ed|es)?(?![\w-])/i, 'workflow_dispatch'],
]

const SUCCESS_CLAIM = /(?<![\w.-])(?:green|succe(?:ss|ed|eds|eded|ssful|ssfully)|pass(?:es|ed|ing)?)(?![\w-])/i

/** A gate's or a tool's own verdict (`check green`, `make verify passed`, `lint is clean`): no claim about a workflow's run. */
const GATE_VERDICT =
  /(?<![\w.-])(?:make [\w-]+|(?:action|yaml)?lint|check(?:-\w+)?|tests?)\s+(?:is\s+)?(?:passes|passed|green|clean|ok)(?![\w-])/gi

/** After a "no run" phrase, a word that makes it about how runs ended (no run failed, never ran green), not that none ran. */
const OUTCOME = /(?<![\w-])(?:fail\w*|red|cancel\w*|skip\w*|errors?|green|succe\w*|pass\w*|timed out)(?![\w-])/i

/** The phrases that say the workflow did not run: `no push run of x`, `starts no x job`, `x does not run`. */
function absencePhrases(path: string): RegExp[] {
  const stem = escaped(path.slice(path.lastIndexOf('/') + 1).replace(/\.ya?ml$/, ''))
  const name = `(?:the )?(?<![\\w.-])(?:\\.github/workflows/)?${stem}(?:\\.ya?ml)?(?![\\w-])(?: workflow)?`
  const no = '(?<![\\w-])no (?:(?:push|pull[ _-]request|scheduled?|dispatch(?:ed)?|new) )?'
  return [
    new RegExp(`${no}(?:workflow )?(?:runs?|jobs?) (?:of|for|from) ${name}`, 'i'),
    new RegExp(`${no}${name} (?:runs?|jobs?)(?![\\w-])`, 'i'),
    new RegExp(
      `${name} (?:(?:did|does|do|will|must|should|may) not|never|no longer) (?:run|ran|runs|start(?:s|ed)?|trigger(?:s|ed)?|fire[sd]?)(?![\\w-])`,
      'i',
    ),
  ]
}

/**
 * What a line says of one workflow's absence: null when it says no such thing, else the events it names beside it (empty:
 * any event) and whether the rest of the line still claims a success that is no gate's own verdict. Clauses end at `;` or
 * a full stop.
 */
function absenceClaim(text: string, path: string): { events: string[]; alsoRan: boolean } | null {
  const phrases = absencePhrases(path)
  const events = new Set<string>()
  let absent = false
  let alsoRan = false
  for (const clause of text.replace(LINT_VERDICT, ' ').split(/;|\.(?=\s|$)/)) {
    let rest = clause
    for (const phrase of phrases) {
      const found = phrase.exec(rest)
      if (!found || OUTCOME.test(rest.slice(found.index + found[0].length))) continue
      absent = true
      for (const [word, event] of EVENTS) if (word.test(clause)) events.add(event)
      rest = rest.replace(phrase, ' ')
    }
    alsoRan ||= SUCCESS_CLAIM.test(rest.replace(GATE_VERDICT, ' '))
  }
  return absent ? { events: [...events], alsoRan } : null
}

/** What the runs of one workflow on the head said, for the line that stored a lack: `none`, or `cancelled 2, failure 1`. */
function summary(runs: readonly WorkflowRun[]): string {
  if (runs.length === 0) return 'none ran'
  const counts = new Map<string, number>()
  for (const run of runs) {
    const word = run.status === 'completed' ? (run.conclusion ?? 'no conclusion') : run.status
    counts.set(word, (counts.get(word) ?? 0) + 1)
  }
  return [...counts].map(([word, count]) => `${word} ${count}`).join(', ')
}

/**
 * The events that cannot start a workflow on the merge of a change into the default branch: a pull request's (its head
 * only), a schedule and a dispatch. A successful run of one of them is the proof a met line may cite by its run id.
 */
const OFF_MERGE_EVENTS: ReadonlySet<string> = new Set(['pull_request', 'schedule', 'workflow_dispatch'])

/** The Actions run ids a text names: numbers of the length GitHub gives them. A number GitHub lists no run for is no run. */
export function runIdsOf(text: string): number[] {
  return [...text.matchAll(/(?<!\d)\d{9,12}(?!\d)/g)].map((match) => Number(match[0]))
}

/** The run ids the met lines name that are about a workflow the ship touched: the ones GitHub is asked for. */
export function citedRunIds(
  lines: readonly { status: string; text: string }[],
  workflows: readonly string[],
): number[] {
  const ids = new Set<number>()
  for (const line of lines) {
    if (line.status !== 'met' || !workflows.some((path) => namesWorkflow(line.text, path))) continue
    for (const id of runIdsOf(line.text)) ids.add(id)
  }
  return [...ids]
}

/**
 * A successful run of `path` whose id the line names, started by an event that cannot fire on the merge: the proof the
 * line cites in place of a run of the shipped head.
 */
function citedRun(text: string, path: string, runs: readonly WorkflowRun[]): WorkflowRun | undefined {
  const named = runIdsOf(text)
  return runs.find(
    (run) =>
      run.path === path &&
      run.id !== undefined &&
      named.includes(run.id) &&
      run.status === 'completed' &&
      run.conclusion === 'success' &&
      run.event !== undefined &&
      OFF_MERGE_EVENTS.has(run.event),
  )
}

/**
 * The workflows of the ship whose run of the shipped commit a newer push cancelled: a cancelled push run of it, and no run
 * of the heads that ended any other way (a skipped one aside). A concurrency group drops the waiting run, so only a run on
 * a later commit can prove such a workflow.
 */
export function supersededWorkflows(input: {
  workflows: readonly string[]
  runs: readonly WorkflowRun[]
  heads: readonly string[]
  /** the commit on the default branch the ship stands for */
  shipped: string
}): string[] {
  const heads = new Set(input.heads)
  return input.workflows.filter((path) => {
    const own = input.runs.filter((run) => run.path === path && heads.has(run.sha) && run.conclusion !== 'skipped')
    return (
      own.every((run) => run.status === 'completed' && run.conclusion === 'cancelled') &&
      // a run whose event GitHub did not name may be the push's
      own.some((run) => run.sha === input.shipped && (run.event ?? 'push') === 'push')
    )
  })
}

/**
 * The workflows of the ship that only a hand start ran on the heads, if anything did (a skipped run aside), and none
 * green. GitHub takes a branch or a tag for `workflow_dispatch` and files the run under the tip of that moment, so once the
 * default branch moved on no run can have the shipped head: a later hand-started run proves such a workflow.
 */
export function handStartedWorkflows(input: {
  workflows: readonly string[]
  runs: readonly WorkflowRun[]
  heads: readonly string[]
}): string[] {
  const heads = new Set(input.heads)
  return input.workflows.filter((path) =>
    input.runs
      .filter((run) => run.path === path && heads.has(run.sha) && run.conclusion !== 'skipped')
      .every((run) => run.event === 'workflow_dispatch' && run.conclusion !== 'success'),
  )
}

/**
 * A met line on a workflow cites a successful run of it on the shipped head: where it names a workflow file the ship
 * touched, is no static check of the file (`isStaticCheck`) and `runs` (the Actions runs of the head) holds no completed
 * success of that file, the line is stored as not met, with what the runs did say, and its 1-based number is named in
 * `unproven`. Instead of a run of the head, a line may cite by its run id a successful run of that workflow started by an
 * event that cannot fire on the merge (`OFF_MERGE_EVENTS`): it stands, and its stored text names the run that proved it.
 * So does a line whose workflow has a successful run in `later`, and its stored text names that run.
 * Lines that are not met, or name no workflow of the ship, stand. A line that says the workflow did not run
 * (`absenceClaim`) is proven the other way: by no run of it on the head, of the events it names, a skipped one aside.
 * Pure; `runs` null (GitHub could not be read) leaves every line as stated (NL23).
 */
export function proveWorkflows(input: {
  acceptance: AcceptanceEvidence
  /** the workflow files the ship touched */
  workflows: readonly string[]
  runs: readonly WorkflowRun[] | null
  /** the commits the shipped head is: what a run must have run for */
  heads: readonly string[]
  /** the run ids a met line names that GitHub could not be asked for: such a line is stated, not judged (NL23) */
  unread?: readonly number[]
  /**
   * successful runs that stand in for one of the head: on a commit that contains the shipped one (`supersededWorkflows`),
   * or started by hand on it or a later one (`handStartedWorkflows`)
   */
  later?: readonly WorkflowRun[]
  /** the workflows whose later runs could not be read: a line that names one is stated, not judged (NL23) */
  unreadLater?: readonly string[]
}): AcceptanceEvidence {
  const { acceptance, runs } = input
  if (!runs || input.workflows.length === 0) return acceptance
  const heads = new Set(input.heads)
  const unread = input.unread ?? []
  const unproven: number[] = []
  const statements = acceptance.statements.map((line, index) => {
    if (line.status !== 'met') return line
    if (
      runIdsOf(line.text).some((id) => unread.includes(id)) &&
      input.workflows.some((path) => namesWorkflow(line.text, path))
    )
      return line
    if (input.unreadLater?.some((path) => namesWorkflow(line.text, path))) return line
    let note: string | undefined
    for (const path of input.workflows) {
      if (!namesWorkflow(line.text, path)) continue
      if (isStaticCheck(line.text, input.workflows)) continue
      const own = runs.filter((run) => run.path === path && heads.has(run.sha))
      const head = [...heads][0]?.slice(0, 7) ?? ''
      const absent = absenceClaim(line.text, path)
      // a run whose event GitHub did not name counts against any event
      const forbidden = own.filter(
        (run) =>
          run.conclusion !== 'skipped' && (!absent?.events.length || !run.event || absent.events.includes(run.event)),
      )
      const succeeded = own.some((run) => run.status === 'completed' && run.conclusion === 'success')
      const cited = succeeded ? undefined : citedRun(line.text, path, runs)
      const after = succeeded || cited ? undefined : input.later?.find((run) => run.path === path)
      let lack: string | null = null
      if (absent && forbidden.length > 0) lack = `a run of ${path} on the shipped head ${head} (${summary(forbidden)})`
      else if ((!absent || absent.alsoRan) && !succeeded && !cited && !after)
        lack = `no successful run of ${path} on the shipped head ${head} (${summary(own)})`
      if (!lack) {
        if (absent && !absent.alsoRan) continue
        const file = path.slice(path.lastIndexOf('/') + 1)
        if (cited)
          note ??= `[proof: run ${cited.id}, a ${cited.event ?? 'unknown'} run of ${file} that succeeded; its triggers cannot fire on the shipped head]`
        if (after) {
          const [holds, why] =
            after.event === 'workflow_dispatch'
              ? ['is or contains', 'it was started by hand']
              : ['contains', 'a newer push cancelled its run']
          note ??= `[proof: run ${after.id ?? 'unnamed'} of ${file} succeeded on ${after.sha.slice(0, 7)}, which ${holds} the shipped head ${head}; ${why}]`
        }
        continue
      }
      unproven.push(index + 1)
      const why = `${lack}; stated met: `
      return { status: 'not_met' as const, text: (why + line.text).slice(0, MAX_STATEMENT_CHARS) }
    }
    if (!note) return line
    const room = MAX_STATEMENT_CHARS - note.length - 1
    return { ...line, text: `${line.text.slice(0, room)} ${note}` }
  })
  if (unproven.length > 0) return { ...acceptance, statements, unproven }
  const annotated = statements.some((line, index) => line !== acceptance.statements[index])
  return annotated ? { ...acceptance, statements } : acceptance
}
