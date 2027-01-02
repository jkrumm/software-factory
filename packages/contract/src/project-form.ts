/**
 * How each key of `project.yaml` is edited: the Console's form reads it from the setup model instead of knowing keys. The
 * kind, the choices and the order come from the file's JSON Schema; the words (label, group, unit, a choice's short name)
 * stand here, keyed by the key's path. A key with no entry shows its own name, and `make check` names it in a notice
 * (`scripts/project-schema.ts`).
 */

export const SETTING_KINDS = ['yes_no', 'choice', 'number', 'time', 'text', 'list'] as const
export type SettingKind = (typeof SETTING_KINDS)[number]

/** The JSON Schema of a key, as far as the form reads it. */
export interface SettingNode {
  type?: unknown
  enum?: readonly unknown[]
  const?: unknown
  pattern?: string
  description?: string
  /** a retired key: accepted and dropped, read by nothing */
  deprecated?: boolean
  default?: unknown
  items?: SettingNode
  properties?: Record<string, SettingNode>
  additionalProperties?: SettingNode | boolean
  anyOf?: readonly SettingNode[]
}

/** The group of a key is its first word's: a key added under a known one needs a label only. */
const GROUPS: Record<string, string> = {
  apiVersion: 'Repo',
  name: 'Repo',
  host: 'Repo',
  work: 'Repo',
  members: 'Repo',
  deploy: 'Deploy',
  views: 'Landing',
  ship: 'Landing',
  merge: 'Landing',
  ciWorkflow: 'Landing',
  batch: 'Checks',
  shipping: 'Landing',
  accounts: 'Leads',
  rules: 'Leads',
  leads: 'Leads',
  lanes: 'Leads',
  env: 'Leads',
  slots: 'Checks',
  steps: 'Checks',
  budgets: 'Checks',
  checks: 'Checks',
  doctor: 'Checks',
  hygiene: 'Upkeep',
  signals: 'Alerts',
  heal: 'Alerts',
  plan: 'Planning',
  about: 'Public record',
}

export const OTHER_GROUP = 'Other'

/** At most four words each (`packages/contract/test/project-form.test.ts`). */
const LABELS: Record<string, string> = {
  apiVersion: 'File format',
  name: 'Name',
  host: 'Alert host',
  work: 'Work repo',
  members: 'Member repos',
  deploy: 'Deploy',
  'deploy.mode': 'Deploys by',
  'deploy.targets': 'Verified places',
  'deploy.hold': 'Watch time',
  'deploy.paths': 'Deploying paths',
  'deploy.cadence': 'Releases every',
  'deploy.public': 'Public version from',
  'deploy.public.branch': 'Public branch',
  'deploy.public.tag': 'Public release tags',
  'deploy.probes': 'Web checks',
  views: 'Screen files',
  ship: 'Changes land by',
  merge: 'Who merges',
  ciWorkflow: 'CI workflow',
  batch: 'Full test runs',
  'batch.changes': 'Changes per run',
  'batch.after': 'Longest wait',
  'batch.workflow': 'Test workflow',
  'batch.inputs': 'Workflow inputs',
  'batch.paths': 'Tested paths',
  shipping: 'Shipping reasons',
  'shipping.noBatch': 'Why no batch',
  'shipping.noCadence': 'Why no timer',
  accounts: 'Claude accounts',
  rules: 'Extra rule files',
  leads: 'Most leads',
  lanes: 'Lanes',
  env: 'Variables',
  slots: 'Test slots',
  'slots.run': 'Longest test run',
  steps: 'Check steps',
  'steps.defaults': 'Step defaults',
  'steps.defaults.image': 'Step image',
  'steps.defaults.platforms': 'Step platforms',
  'steps.defaults.network': 'Steps use network',
  'steps.defaults.git': 'Steps need history',
  'steps.defaults.bun': 'Step Bun version',
  'steps.defaults.where': 'Where steps run',
  'steps.defaults.why': 'Why they stay',
  budgets: 'Budgets',
  'budgets.fast': 'Fast check time',
  'budgets.peak': 'Peak memory',
  'budgets.fail': 'Failing steps share',
  'budgets.documents': 'Document sizes',
  checks: 'Check tiers',
  'checks.fast': 'Fast check',
  'checks.quick': 'Quick check',
  'checks.full': 'Full check',
  'checks.ci': 'CI runs full',
  'checks.ownSlots': 'Takes own slots',
  'checks.offMini': 'Off-mini steps',
  doctor: 'Host check',
  hygiene: 'Upkeep',
  'hygiene.check': 'Weekly check run',
  'hygiene.reason': 'Reason for exception',
  'hygiene.idleAfterDays': 'Idle after',
  'hygiene.deps': 'Dependency refresh bar',
  'hygiene.deps.runtimeStaleDays': 'Runtime behind for',
  'hygiene.deps.behindRows': 'Dependencies behind',
  'hygiene.readme': 'README must sell',
  'hygiene.pages': 'Extra pages read',
  'hygiene.holds': 'Held versions',
  'hygiene.waive': 'Waived findings',
  'hygiene.skip': 'Skipped probes',
  'hygiene.only': 'Only these probes',
  'hygiene.probes': 'Own probes',
  signals: 'Signal sources',
  'signals.github': 'GitHub issues',
  'signals.github.label': 'Issue label',
  'signals.github.checks': 'Red checks file',
  'signals.github.author': 'Issue author',
  'signals.github.since': 'Issues since',
  'signals.launchd': 'Watched services',
  heal: 'Self-healing alerts',
  plan: 'Planning',
  'plan.filing': 'Rows are filed',
  about: 'Public record',
  'about.title': 'Display name',
  'about.line': 'Short description',
  'about.text': 'Long description',
  'about.state': 'Maturity',
  'about.group': 'Shown with',
  'about.parent': 'Shown under',
  'about.site': 'Website',
  'about.docs': 'Documentation address',
  'about.packages': 'Published packages',
  'about.topics': 'Topics',
  'about.uses': 'Built with',
  'about.facts': 'Facts',
  'about.figures': 'Live numbers',
  'about.credit': 'Credit file',
  'about.private': 'Private repo',
  'about.show': 'Listed in public',
}

const UNITS: Record<string, string> = {
  'batch.changes': 'changes',
  leads: 'leads',
  'hygiene.idleAfterDays': 'days',
  'hygiene.deps.runtimeStaleDays': 'days',
  'hygiene.deps.behindRows': 'dependencies',
}

const PLATFORMS = { 'linux/amd64': 'Intel', 'linux/arm64': 'Arm' }

const CHOICES: Record<string, Record<string, string>> = {
  apiVersion: { 'factory/v2': 'Version 2' },
  'deploy.mode': { auto: 'Push deploys', make: 'make deploy', agentic: 'Lead decides', none: 'Nothing deploys' },
  merge: { factory: 'Factory', person: 'A person' },
  'steps.defaults.platforms': PLATFORMS,
  'steps.defaults.where': { mini: 'Mini' },
  'hygiene.readme': { sells: 'Yes' },
  'hygiene.only': { dependabot: 'Dependabot' },
  'plan.filing': { ready: 'When ready', merge: 'All at once' },
  'about.state': { live: 'Live', beta: 'Beta', building: 'Building', personal: 'Personal' },
  'about.group': { product: 'Products', stack: 'Stack' },
}

/** The pattern of a duration (`30m`, `2d`) as the schema writes it. */
const DURATION_PATTERN = '^(\\d+)(s|m|h|d)$'

/** The node without its `null` branch: `object | null` is edited as the object. */
function valueNode(node: SettingNode): SettingNode {
  const branches = node.anyOf?.filter((branch) => branch.type !== 'null')
  const [only] = branches ?? []
  return only && branches?.length === 1 ? only : node
}

/** The keys an object node names, those of every branch of a union of objects (`deploy.public`); `null` for a leaf. */
export function childKeys(node: SettingNode): Record<string, SettingNode> | null {
  const value = valueNode(node)
  if (value.properties) return value.properties
  const named = (value.anyOf ?? []).flatMap((branch) => (branch.properties ? [branch.properties] : []))
  return named.length > 0 ? Object.assign({}, ...named) : null
}

/** Whether the node also takes entries under names of its own (`steps`, `lanes`): a list, whatever keys it names. */
export const isMap = (node: SettingNode): boolean => typeof valueNode(node).additionalProperties === 'object'

function kindOf(node: SettingNode): SettingKind {
  const value = valueNode(node)
  if (value.enum || value.const !== undefined) return 'choice'
  if (value.type === 'boolean') return 'yes_no'
  if (value.type === 'integer' || value.type === 'number') return 'number'
  if (value.type === 'array' || isMap(value)) return 'list'
  return value.pattern === DURATION_PATTERN ? 'time' : 'text'
}

/** What the form knows of one key. */
export interface SettingForm {
  kind: SettingKind
  /** of a `choice`, and of a `list` whose entries are one of a few; else empty */
  choices: { value: string; label: string }[]
  unit: string | null
  label: string
  group: string
}

export function settingForm(path: string, node: SettingNode): SettingForm {
  const value = valueNode(node)
  const offered = value.enum ?? value.items?.enum ?? (value.const === undefined ? [] : [value.const])
  const names = CHOICES[path]
  return {
    kind: kindOf(node),
    choices: offered.map((choice) => ({ value: String(choice), label: names?.[String(choice)] ?? String(choice) })),
    unit: UNITS[path] ?? null,
    label: LABELS[path] ?? path.slice(path.lastIndexOf('.') + 1),
    group: GROUPS[path.split('.')[0] ?? ''] ?? OTHER_GROUP,
  }
}

/** The keys of the schema the form has no words for, each as a line: a label, a group or a choice's name is missing. */
export function unworded(root: SettingNode, prefix = ''): string[] {
  return Object.entries(childKeys(root) ?? {}).flatMap(([key, node]) => {
    if (node.description === undefined || node.deprecated === true) return []
    const path = `${prefix}${key}`
    const form = settingForm(path, node)
    const missing = [
      ...(LABELS[path] === undefined ? ['label'] : []),
      ...(form.group === OTHER_GROUP ? ['group'] : []),
      ...(form.choices.some((choice) => CHOICES[path]?.[choice.value] === undefined) ? ['choice names'] : []),
    ]
    return [...(missing.length > 0 ? [`${path} (${missing.join(', ')})`] : []), ...unworded(node, `${path}.`)]
  })
}
