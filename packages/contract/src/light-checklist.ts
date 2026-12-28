import { namedPaths } from './paths.ts'

/**
 * The light checklist: what a filing needs for its lead to finish on the first pass on the cheap seat. One pure function
 * over the facts record that `textFacts` (an Issue's or signal's text) and a plan row's `facts` both give, so the advice a filer
 * reads, the seat line of `plan check` and the rule that seats an Issue read the same items. It reads what a function can
 * read; "one repo" and "premise re-checked" stay with the planner.
 */

/** More distinct files than this in `what` and `change` and the work is not one edit. */
const PATHS_ABOVE = 5

/**
 * Work whose words say it touches a migration, security or a public surface stays on the lead row even when triage called
 * it `small`: the words are read from the filing, a deterministic net a lead's text cannot talk its way past. A false
 * hit costs a cheap seat, a miss costs a regression.
 */
const OUT_OF_SCOPE =
  /\b(?:migrat\w*|secur\w*|auth(?:n|z|entication|orization|orisation)?|permissions?|credentials?|secrets?|passwords?|vulnerab\w*|cve-\d+|policy\.ts|breaking change|public (?:api|surface)|new (?:route|endpoint|verb|command|api|screen))\b|\.sql\b/i

/** Whether the filing's words keep the Issue off the light seat. */
export const outOfScope = (text: string): boolean => OUT_OF_SCOPE.test(text)

/**
 * Layout on a screen: a lead has to render and look, and the cheap seat ends blocked on it. Measured over 30 days to
 * 2026-12-28 (2,161 light first attempts on triage's `small` and the checklist): 17 % ended blocked with these words
 * against 9 % without (NL101).
 */
const LAYOUT = /\b(?:layout|viewport|phone|\d{3,4}\s?px|overflow\w*|clip(?:s|ped)?|squeez\w*|overlap\w*)\b/i
/** Words that say layout in a title alone: in a body they also name a database row or a factory card. */
const LAYOUT_TITLE =
  /\b(?:px|wraps?|truncat\w*|ellips\w*|wide|narrow|row|card|button|chip|column|toolbar|sidebar|hidden|cuts?)\b/i

/** Whether the filing is layout work: by its title, or by the words of what it was filed with. */
export const layoutWork = (title: string, text: string): boolean =>
  LAYOUT.test(`${title}\n${text}`) || LAYOUT_TITLE.test(title)

/** A choice the lead is left to make. */
const OPEN_CHOICE = /\b(?:either|whichever|tbd|to be decided|decide whether|choose between|up to the lead)\b/i
/** A code span: the command or file a check names. */
const CODE_SPAN = /`[^`\n]+`/

export const LIGHT_ITEMS = ['paths', 'check', 'choice', 'not', 'scope', 'layout'] as const
export type LightItem = (typeof LIGHT_ITEMS)[number]

/** What to add for an item that misses, one sentence each. `scope` has nothing to add: it is a word to leave out. */
export const LIGHT_ITEM_ADVICE: Readonly<Record<LightItem, string>> = {
  layout: 'layout work on a screen keeps it on the lead row',
  paths: 'name one to five files in what or change',
  check: 'put a command in acceptance, in backticks',
  choice: 'settle the open choice in decided',
  not: 'say in not what is out of scope',
  scope: 'a migration, security or public-surface word keeps it on the lead row',
}

const strings = (value: unknown): string[] => {
  if (typeof value === 'string') return [value]
  if (value === null || typeof value !== 'object') return []
  return Object.values(value).flatMap(strings)
}

/** The text of a fact. An empty YAML key (`not:`), `[]`, `{}` and the `null` a stored note prints for them say nothing. */
const factText = (value: unknown): string => {
  const text = strings(value).join('\n').trim()
  return text === 'null' || text === '[]' || text === '{}' ? '' : text
}

/**
 * The items a filing misses for the light seat, in list order; empty: it reads as one edit. `paths`: `what` and `change`
 * name no file, or more than five; a folder row's own `paths` field, when given, is counted instead. `check`: `acceptance` holds no code span. `choice`: `change` or `decided` leaves a choice
 * open. `not`: the `not` key is empty. `scope`: a word that keeps a small off the light seat, anywhere in the facts. `layout`: a layout word anywhere in the facts.
 */
export function lightChecklist(facts: Readonly<Record<string, unknown>>, paths?: readonly string[]): LightItem[] {
  const missed: LightItem[] = []
  const named = paths ?? namedPaths([facts.what, facts.change])
  if (named.length === 0 || named.length > PATHS_ABOVE) missed.push('paths')
  if (!CODE_SPAN.test(factText(facts.acceptance))) missed.push('check')
  if (OPEN_CHOICE.test(`${factText(facts.change)}\n${factText(facts.decided)}`)) missed.push('choice')
  if (!factText(facts.not)) missed.push('not')
  const all = Object.values(facts).map(factText).join('\n')
  if (outOfScope(all)) missed.push('scope')
  if (layoutWork('', all)) missed.push('layout')
  return missed
}

/**
 * The advice line for a filing one or two edits from the light seat, or null: three or more misses, or `scope` or `layout` among
 * them, say nothing (the work is not one edit, or a word keeps it off).
 */
export function lightAdvice(facts: Readonly<Record<string, unknown>>): string | null {
  const missed = lightChecklist(facts)
  if (missed.length === 0 || missed.length > 2 || missed.includes('scope') || missed.includes('layout')) return null
  return `one edit from the light seat: ${missed.map((item) => LIGHT_ITEM_ADVICE[item]).join('; ')}`
}
