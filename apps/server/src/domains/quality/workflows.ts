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
}

/** The workflow files among `paths`. */
export const workflowFiles = (paths: readonly string[]): string[] => paths.filter((path) => WORKFLOW_FILE.test(path))

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Whether an acceptance line names the workflow: its file name (`demo-apps.yml`) or its stem (`demo-apps`) as a word, so
 * `demo-apps-2` and `my-demo-apps` are other names. A line that names no workflow is not about one.
 */
export function namesWorkflow(text: string, path: string): boolean {
  const file = path.slice(path.lastIndexOf('/') + 1)
  const stem = file.replace(/\.ya?ml$/, '')
  return new RegExp(`(?<![\\w.-])(?:${escaped(file)}|${escaped(stem)})(?![\\w-])`, 'i').test(text)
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
 * A met line on a workflow cites a successful run of it on the shipped head: where it names a workflow file the ship
 * touched, is no static check of the file (`isStaticCheck`) and `runs` (the Actions runs of the head) holds no completed success of that file, the line is stored as not
 * met, with what the runs did say, and its 1-based number is named in `unproven`. Lines that are not met, or name no
 * workflow of the ship, stand. A line that says the workflow did not run (`absenceClaim`) is proven the other way: by no
 * run of it on the head, of the events it names, a skipped one aside. Pure; `runs` null (GitHub could not be read) leaves every line as stated (NL23).
 */
export function proveWorkflows(input: {
  acceptance: AcceptanceEvidence
  /** the workflow files the ship touched */
  workflows: readonly string[]
  runs: readonly WorkflowRun[] | null
  /** the commits the shipped head is: what a run must have run for */
  heads: readonly string[]
}): AcceptanceEvidence {
  const { acceptance, runs } = input
  if (!runs || input.workflows.length === 0) return acceptance
  const heads = new Set(input.heads)
  const unproven: number[] = []
  const statements = acceptance.statements.map((line, index) => {
    if (line.status !== 'met') return line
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
      let lack: string | null = null
      if (absent && forbidden.length > 0) lack = `a run of ${path} on the shipped head ${head} (${summary(forbidden)})`
      else if ((!absent || absent.alsoRan) && !succeeded)
        lack = `no successful run of ${path} on the shipped head ${head} (${summary(own)})`
      if (!lack) continue
      unproven.push(index + 1)
      const why = `${lack}; stated met: `
      return { status: 'not_met' as const, text: (why + line.text).slice(0, MAX_STATEMENT_CHARS) }
    }
    return line
  })
  return unproven.length > 0 ? { ...acceptance, statements, unproven } : acceptance
}
