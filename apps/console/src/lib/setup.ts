import type { ProjectHygieneModel, ProjectPageModel, ProjectSetupField } from '@software-factory/contract'
import { findingTitle, type Headline, productionProblems } from '@/lib/project'

/** The pure logic of a repo's setup page: which settings stand open, what a change says to the chat, and the head. */

/** A setting the form shows without unfolding, with the few words beside it. */
interface Shown {
  path: string
  label?: string
  hint: string
  /** what an unset yes/no key means, where the factory acts on it without being told */
  unset?: string
}

/** The group the repo's two shipping sentences stand in, above its settings. */
export const HOW_IT_SHIPS = 'How it ships'

const SHOWN_GROUPS: readonly { title: string; settings: readonly Shown[] }[] = [
  {
    title: HOW_IT_SHIPS,
    settings: [
      { path: 'deploy.mode', label: 'Goes live by', hint: 'what a shipped change takes to production' },
      { path: 'deploy.hold', label: 'Watched for', hint: 'then a change counts as done' },
      { path: 'deploy.targets', label: 'Proven with', hint: 'runs after it went live' },
    ],
  },
  {
    title: 'What a check may cost',
    settings: [
      { path: 'budgets.fast', label: 'The short check', hint: 'for the middle run of a day' },
      { path: 'slots.run', label: 'One run at most', hint: 'then it is stopped' },
    ],
  },
  {
    title: 'What comes in by itself',
    settings: [
      {
        path: 'signals.github.checks',
        label: 'A red check',
        hint: 'becomes a change at once',
        unset: 'Yes, by default',
      },
      { path: 'signals.github.label', label: 'GitHub issues by label', hint: 'whoever opened them' },
      { path: 'signals.github.author', label: 'Your own GitHub issues', hint: 'every one you open' },
    ],
  },
  {
    title: 'Weekly care',
    settings: [
      { path: 'hygiene.check', hint: 'runs the full check once a week' },
      { path: 'hygiene.holds', hint: 'versions that stay where they are' },
      { path: 'hygiene.waive', label: 'Left as it is', hint: 'findings that stay, each with why' },
    ],
  },
]

export interface FormGroup {
  title: string
  settings: { field: ProjectSetupField; label: string; hint: string; unset: string | undefined }[]
}

/** The open groups with the fields the file has, and every other field in the schema's order: the set ones first. */
export function splitSettings(
  fields: readonly ProjectSetupField[],
  /** a work repo: the factory watches nothing of it unasked, so an unset key has no default to name */
  work = false,
): { open: FormGroup[]; rest: ProjectSetupField[] } {
  const byPath = new Map(fields.map((field) => [field.path, field]))
  const open = SHOWN_GROUPS.map((group) => ({
    title: group.title,
    settings: group.settings.flatMap(({ path, label, hint, unset }) => {
      const field = byPath.get(path)
      return field ? [{ field, label: label ?? field.label, hint, unset: work ? undefined : unset }] : []
    }),
  })).filter((group) => group.settings.length > 0)
  const shown = new Set(open.flatMap((group) => group.settings.map((one) => one.field.path)))
  const others = fields.filter((field) => !shown.has(field.path))
  return { open, rest: [...others.filter((f) => !f.isDefault), ...others.filter((f) => f.isDefault)] }
}

/** What he typed, by the key's path: only the keys whose text differs from the file's. */
export type Draft = Readonly<Record<string, string>>

export function withEdit(draft: Draft, field: ProjectSetupField, value: string): Draft {
  const { [field.path]: _, ...others } = draft
  return value === field.value ? others : { ...others, [field.path]: value }
}

/** A value as the chat and the page name it. */
export function valueWords(field: ProjectSetupField, value: string): string {
  if (value === '') return 'not set'
  if (field.kind === 'yes_no') return value === 'true' ? 'yes' : 'no'
  return field.choices.find((choice) => choice.value === value)?.label ?? value
}

export interface SettingChange {
  field: ProjectSetupField
  to: string
}

export const changesOf = (fields: readonly ProjectSetupField[], draft: Draft): SettingChange[] =>
  fields.flatMap((field) => {
    const to = draft[field.path]
    return to === undefined || to === field.value ? [] : [{ field, to }]
  })

const quoted = (value: string): string =>
  value === '' ? '(unset)' : value.includes('\n') ? `\n${value.replace(/^/gm, '    ')}\n` : value

/** The sentence that asks an agent for the changes: the keys and values as the file writes them. */
export const changeSentence = (repo: string, changes: readonly SettingChange[]): string =>
  [
    `Change project.yaml of ${repo} and land it:`,
    ...changes.map(({ field, to }) => `- ${field.path}: from ${quoted(field.value)} to ${quoted(to)}`),
  ].join('\n')

const NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
const countWords = (n: number): string => NUMBERS[n] ?? String(n)
const capital = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`

export const footWords = (n: number, repo: string): { line: string; act: string } => ({
  line: `${capital(countWords(n))} ${n === 1 ? 'setting changes' : 'settings change'}. An agent writes ${n === 1 ? 'it' : 'them'} to ${repo} and lands ${n === 1 ? 'it' : 'them'}.`,
  act: `Change ${countWords(n)} ${n === 1 ? 'setting' : 'settings'}`,
})

/** How the repo stands, in one sentence: production first, then what the checks found. */
export function setupHeadline(
  name: string,
  production: ProjectPageModel['production'],
  checks: ProjectHygieneModel['checks'],
): Headline {
  const problems = productionProblems(production)
  const broken = problems.some((problem) => problem.what === 'incident')
  const health = problems.length === 0 ? 'is healthy' : broken ? 'is not healthy' : 'has a regression'
  const n = checks.findings
  const gap = checkGap(checks)
  const found = n > 0 ? `${countWords(n)} ${n === 1 ? 'finding waits' : 'findings wait'}` : (gap ?? 'no findings')
  const unsure = n > 0 || gap !== null
  return { tone: broken ? 'bad' : problems.length > 0 || unsure ? 'warn' : 'good', text: `${name} ${health}, ${found}` }
}

/** What keeps "no findings" from being said: a sweep that never ran, or that did not finish its part. */
export function checkGap({ lastPassAt, outcome, notRun }: ProjectHygieneModel['checks']): string | null {
  if (!lastPassAt) return 'not checked yet'
  if (outcome === 'failed') return 'the judgment of the files failed'
  if (notRun > 0) return `${countWords(notRun)} ${notRun === 1 ? 'check' : 'checks'} did not run`
  return outcome === 'answered' ? null : 'the files were not judged'
}

/** The sentence that leaves a finding where it is: the factory waives it by its exact key. */
export const leaveSentence = (repo: string, finding: { title: string; key: string }): string =>
  `Leave the finding "${findingTitle(finding.title)}" of ${repo} as it is: add the key ${finding.key} to hygiene.waive in project.yaml with the reason, and land it.`

export const fixSentence = (repo: string, finding: { title: string; key: string }): string =>
  `Fix now in ${repo}: ${findingTitle(finding.title)} (finding ${finding.key})`
