import { existsSync, readdirSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { PlanKey, parseYamlText } from '@software-factory/contract/plan'
import { parsePlanMd } from '@software-factory/contract/plan-folder'
import { EXIT, FactoryError, usage } from './exit.ts'
import type { Io } from './operation.ts'
import { render } from './output.ts'
import { checkFolder } from './plan-folder-check.ts'
import { legacyRows } from './plan-later.ts'
import {
  type Commands,
  land,
  openTree,
  refuseWorkRows,
  type Scratch,
  type ShownRow,
  startedIssue,
} from './plan-put-shared.ts'

/**
 * `factory plan put <project>/<plan> --folder <dir>`: a whole plan in one commit, `plan.md` included. A row on the
 * default branch that the folder lacks stays unless `--drop` names it, and a key in `done/` is left as it is. After the
 * landing the rows are read and filed at once, and in a chat (FACTORY_THREAD) the landing is told to it, so the plan is
 * the chat's (`docs/plan.md` "After a row is filed").
 */

export interface FolderPut {
  project: string
  plan: string
  folder: string
  drop: readonly string[]
  dryRun: boolean
  format: 'json' | 'plain'
}

/** The fields of a row that a started lead is not told of and that change nothing about its Issue. */
const DEAF: readonly (readonly [string, readonly string[]])[] = [
  ['title', ['title']],
  ['waits', ['after', 'needs', 'gates', 'follows', 'supersedes']],
  ['seat', ['seat']],
  ['checkpoint', ['checkpoint']],
  ['kind', ['kind']],
  ['repo', ['repo']],
  ['lane', ['lane']],
  ['prio', ['prio']],
]

interface Started {
  key: string
  issue: string
  /** what of the change does not reach that Issue; a dropped row: it runs on */
  ignored: string[]
}

interface Changes {
  added: string[]
  changed: string[]
  dropped: string[]
  /** keys that are in `done/`: left as they are */
  done: string[]
  /** dropped keys that are no row of the plan */
  absent: string[]
  plan: boolean
  /** the text each written row has now */
  rows: Map<string, string>
}

interface Filing {
  filed: { key: string; issue: string }[]
  first: { key: string; issue: string } | null
  /** why nothing was filed for the added rows */
  none: string | null
}

interface Price {
  seats: Record<string, number>
  dollars: number | null
  unpriced: number
}

const headOf = (text: string): Record<string, unknown> => {
  const parsed = parseYamlText(text)
  return parsed.ok && typeof parsed.value === 'object' && parsed.value !== null
    ? (parsed.value as Record<string, unknown>)
    : {}
}

const differs = (before: string, after: string): string[] => {
  const [from, to] = [headOf(before), headOf(after)]
  return DEAF.flatMap(([name, fields]) =>
    fields.some((field) => JSON.stringify(from[field]) !== JSON.stringify(to[field])) ? [name] : [],
  )
}

/** The files of the draft folder: `plan.md` and the row files; anything else is the writer's own notes. */
async function draftOf(io: Io, folder: string, drop: readonly string[]): Promise<Map<string, string>> {
  const dir = resolve(io.cwd?.() ?? process.cwd(), folder)
  let names: string[]
  try {
    names = readdirSync(dir, { withFileTypes: true })
      .filter((each) => each.isFile() && (each.name === 'plan.md' || each.name.endsWith('.yaml')))
      .map((each) => each.name)
      .sort()
  } catch (error) {
    throw usage(`--folder: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (names.length === 0 && drop.length === 0) throw usage(`--folder: no plan.md and no <key>.yaml in ${folder}`)
  const files = new Map<string, string>()
  for (const name of names) {
    const text = await io.readFile(join(dir, name))
    files.set(name, text.endsWith('\n') ? text : `${text}\n`)
  }
  for (const key of drop) {
    if (!PlanKey.safeParse(key).success) throw usage(`--drop takes a row key, got: ${key}`)
    if (files.has(`${key}.yaml`)) throw usage(`--drop ${key}: the folder holds ${key}.yaml, so it is not dropped`)
  }
  return files
}

/** Writes the draft over the branch's plan folder and removes the dropped rows; says what that changed. */
async function writeDraft(
  io: Io,
  planDir: string,
  files: ReadonlyMap<string, string>,
  drop: readonly string[],
): Promise<Changes> {
  const changes: Changes = { added: [], changed: [], dropped: [], done: [], absent: [], plan: false, rows: new Map() }
  const isDone = (name: string) => existsSync(join(planDir, 'done', name))
  await mkdir(planDir, { recursive: true })
  for (const [name, text] of files) {
    const key = name.replace(/\.yaml$/, '')
    if (name !== 'plan.md' && isDone(name)) {
      changes.done.push(key)
      continue
    }
    const file = join(planDir, name)
    const before = existsSync(file) ? await io.readFile(file) : null
    if (before === text) continue
    await writeFile(file, text)
    if (name === 'plan.md') {
      changes.plan = true
      continue
    }
    ;(before === null ? changes.added : changes.changed).push(key)
    changes.rows.set(key, text)
  }
  for (const key of drop) {
    const file = join(planDir, `${key}.yaml`)
    if (isDone(`${key}.yaml`)) changes.done.push(key)
    else if (existsSync(file)) {
      await rm(file)
      changes.dropped.push(key)
    } else changes.absent.push(key)
  }
  return changes
}

async function rowsOf(commands: Commands, project: string): Promise<(ShownRow & { plan?: string | null })[]> {
  const shown = await commands.json<{ rows: (ShownRow & { plan?: string | null })[] }>([
    'factory',
    'plan',
    'show',
    project,
  ])
  return shown.rows
}

const slateStatusOf = async (commands: Commands, id: string): Promise<string | null> => {
  const { plans } = await commands.json<{ plans: { plan: string; status: string }[] }>(['factory', 'plan', 'list'])
  return plans.find((each) => each.plan === id)?.status ?? null
}

const isLater = (planMd: string): boolean => {
  const parsed = parsePlanMd(planMd)
  return parsed.ok && parsed.front.later !== undefined
}

/**
 * The `later` block of `plan.md` is how a plan is shelved, so what a chat writes there may not end a hold. Taking the
 * block away follows a message of his; adding it to a paused plan is refused, since the planning pass then ends the pause.
 */
async function refuseHoldChange(
  commands: Commands,
  io: Io,
  input: { id: string; before: string | null; next: string | undefined; message: string | undefined },
): Promise<void> {
  const { id, before, next, message } = input
  if (!io.env.FACTORY_THREAD || next === undefined) return
  const was = before !== null && isLater(before)
  if (was && !isLater(next) && message === undefined)
    throw usage(
      `plan ${id} is later: only a message of his starts it; set FACTORY_MESSAGE to its number, or keep the later block`,
    )
  if (was || !isLater(next)) return
  const status = await slateStatusOf(commands, id)
  if (status === 'paused' || status === 'shelved')
    throw usage(
      `plan ${id} is ${status}: making it later would end that`,
      '',
      `factory plan resume ${id} --reason "<why>"`,
    )
}

/** The changed and dropped rows whose Issue a lead has had. */
async function startedOf(
  commands: Commands,
  input: { changes: Changes; before: ReadonlyMap<string, string>; issues: ReadonlyMap<string, string> },
): Promise<Started[]> {
  const { changes, before, issues } = input
  const started: Started[] = []
  for (const key of [...changes.changed, ...changes.dropped]) {
    const number = await startedIssue(commands, issues.get(key))
    if (number === null) continue
    const next = changes.rows.get(key)
    const ignored = next === undefined ? [] : differs(before.get(key) ?? '', next)
    started.push({ key, issue: number, ignored })
  }
  return started
}

/** Reads and files the landed rows at once, and says what was filed. */
async function fileRows(
  commands: Commands,
  io: Io,
  input: { project: string; plan: string; changes: Changes; had: ReadonlyMap<string, string> },
): Promise<Filing> {
  const { project, plan, changes, had } = input
  // the landing is kept with this session, as a one-row put's is: what it writes next is placed in the plan
  const landed = changes.added[0] ?? changes.changed[0] ?? changes.dropped[0] ?? 'plan.md'
  const sync = await commands.json<{ broken?: { project: string; message: string }[]; errors?: string[] }>([
    'factory',
    'project',
    'sync',
    '--fetch',
    'true',
    '--landed',
    `${project}/${plan}/${landed}`,
  ])
  const pass = await commands.json<{ errors?: string[] }>(['factory', 'plan', 'pass'])
  for (const each of sync.broken?.filter((b) => b.project === project) ?? []) io.err(`plan put: ${each.message}\n`)
  for (const error of [...(sync.errors ?? []), ...(pass.errors ?? [])]) io.err(`plan put: ${error}\n`)
  const rows = (await rowsOf(commands, project)).filter((row) => row.plan === plan)
  const filed = rows.flatMap((row) =>
    row.issue && !had.has(row.key) ? [{ key: row.key, issue: row.issue.replace(/^issue_/, '') }] : [],
  )
  // the first to start: no wait on another row of this plan, the highest priority first
  const open = new Set(rows.filter((row) => row.state !== 'done').map((row) => row.key))
  const free = filed.filter(({ key }) => {
    const head = headOf(changes.rows.get(key) ?? '')
    const waits = [head.needs, head.after].flat().map((wait) => (wait as { row?: string })?.row ?? wait)
    return !waits.some((wait) => typeof wait === 'string' && open.has(wait))
  })
  const prio = (key: string) => Number(headOf(changes.rows.get(key) ?? '').prio ?? 0)
  const first = free.sort((a, b) => prio(b.key) - prio(a.key))[0] ?? null
  let none: string | null = null
  if (filed.length === 0 && changes.added.length > 0) {
    const status = await slateStatusOf(commands, `${project}/${plan}`)
    if (status === 'later') none = 'the plan is later: it files nothing until plan promote'
    else if (status === 'paused' || status === 'shelved')
      none = `the plan is ${status}: it files nothing until it is resumed`
    else none = rows.find((row) => row.key === changes.added[0])?.reason ?? 'no row is due yet'
  }
  return { filed, first, none }
}

const seatOf = (seat: unknown): string => {
  const { role, tier, effort } = (seat ?? {}) as { role?: string; tier?: string; effort?: string }
  return tier ? `${tier} ${effort}` : (role ?? 'lead')
}

/** The added rows by seat and what they are expected to cost, from the cost an Issue of each seat had lately. */
async function priceOf(commands: Commands, changes: Changes): Promise<Price> {
  const seats: Record<string, number> = {}
  for (const key of changes.added) {
    const seat = seatOf(headOf(changes.rows.get(key) ?? '').seat)
    seats[seat] = (seats[seat] ?? 0) + 1
  }
  if (changes.added.length === 0) return { seats, dollars: null, unpriced: 0 }
  interface Row {
    seat: string
    tier: string | null
    effort: string | null
    costPerIssue: number | null
  }
  const read = await commands.json<{ seats: { rows: Row[] } }>(['factory', 'read', 'seats'])
  let dollars: number | null = null
  let unpriced = 0
  for (const [seat, count] of Object.entries(seats)) {
    const cost = read.seats.rows.find(
      (row) => row.seat === seat || (row.seat === 'filed' && `${row.tier} ${row.effort}` === seat),
    )?.costPerIssue
    if (cost === null || cost === undefined) unpriced += count
    else dollars = (dollars ?? 0) + cost * count
  }
  return { seats, dollars: dollars === null ? null : Math.round(dollars * 100) / 100, unpriced }
}

/** Tells the chat of the landing: one act under the message it followed, and the plan is the chat's. */
async function tellChat(
  commands: Commands,
  io: Io,
  input: {
    thread: string
    message: string | undefined
    id: string
    commit: string
    changes: Changes
    dollars: number | null
  },
): Promise<void> {
  const { thread, message, id, commit, changes, dollars } = input
  const cmd = [
    'factory',
    'thread',
    'landed',
    thread,
    '--plan',
    id,
    '--commit',
    commit,
    '--added',
    String(changes.added.length),
    '--changed',
    String(changes.changed.length),
    '--dropped',
    String(changes.dropped.length),
    ...(dollars === null ? [] : ['--dollars', String(dollars)]),
    ...(message ? ['--message', message] : []),
  ]
  try {
    await commands.must(cmd)
  } catch (error) {
    io.err(`plan put: ${error instanceof Error ? error.message : String(error)}\n`)
    io.err(`plan put: the chat is not told of the landing: ${cmd.join(' ')}\n`)
  }
}

interface Made {
  project: string
  plan: string
  dryRun: boolean
  changes: Changes
  started: Started[]
  commit?: string
  filing?: Filing | null
  price?: Price | null
}

const named = (word: string, keys: readonly string[]) =>
  keys.length === 0 ? [] : [`${keys.length} ${word} (${keys.join(', ')})`]

function plainOf({ project, plan, dryRun, changes, started, commit, filing, price }: Made): string {
  const id = `${project}/${plan}`
  const rows = [
    ...named('added', changes.added),
    ...named('changed', changes.changed),
    ...named('dropped', changes.dropped),
  ]
  const wrote = rows.length > 0 || changes.plan
  const head = !wrote ? 'unchanged' : dryRun ? 'would be landed' : 'landed'
  const running = started.map(({ key, issue, ignored }) =>
    changes.dropped.includes(key)
      ? `runs on: ${key} is dropped, but a lead has started Issue ${issue}: it is told, and runs until you cancel it`
      : `started: ${key} is Issue ${issue}; its lead hears the new facts${ignored.length > 0 ? `; the change of ${ignored.join(' and ')} no longer applies` : ''}`,
  )
  const lines = [
    `${head}: ${id}`,
    ...(commit ? [`commit: ${commit}`] : []),
    ...(rows.length > 0 ? [`rows: ${rows.join(', ')}`] : []),
    ...(changes.plan ? ['plan.md: written'] : []),
    ...(changes.done.length > 0 ? [`skipped, done: ${changes.done.join(', ')}`] : []),
    ...(changes.absent.length > 0 ? [`not dropped, no such row: ${changes.absent.join(', ')}`] : []),
    ...running,
  ]
  if (commit) {
    if (!filing) lines.push(`filed: not read; factory plan show ${project}`)
    else {
      if (filing.filed.length > 0)
        lines.push(`filed: ${filing.filed.map((f) => `${f.key} (Issue ${f.issue})`).join(', ')}`)
      if (filing.first) lines.push(`first to start: ${filing.first.key} (Issue ${filing.first.issue})`)
      if (filing.none) lines.push(`filed nothing: ${filing.none}`)
    }
    if (price && changes.added.length > 0) {
      const seats = Object.entries(price.seats).map(([seat, count]) => `${seat} ${count}`)
      const cost =
        price.dollars === null
          ? 'no price'
          : `about ${price.dollars.toFixed(2)} dollars${price.unpriced > 0 ? `, ${price.unpriced} row(s) with no price` : ''}`
      lines.push(`seats: ${seats.join(', ')}`, `cost: ${cost}`)
    }
    lines.push(`stop: factory plan pause ${id} --reason "<why>"`)
  }
  return lines.join('\n')
}

function answer(io: Io, format: 'json' | 'plain', made: Made): number {
  const { rows: _, ...changes } = made.changes
  io.out(render(format, { ok: true, ...made, changes }, plainOf(made)))
  return EXIT.ok
}

export async function putFolder(commands: Commands, io: Io, input: FolderPut, scratch: Scratch): Promise<number> {
  const { project, plan, drop, dryRun, format } = input
  const id = `${project}/${plan}`
  const files = await draftOf(io, input.folder, drop)
  const thread = io.env.FACTORY_THREAD
  const message = io.env.FACTORY_MESSAGE && /^\d+$/.test(io.env.FACTORY_MESSAGE) ? io.env.FACTORY_MESSAGE : undefined
  const { tree } = await openTree(commands, io, { project, plan }, scratch)
  const root = join(tree, 'docs', 'plan')
  const planDir = join(root, plan)
  if (!files.has('plan.md') && !existsSync(join(planDir, 'plan.md')))
    throw usage(
      `no plan ${id} yet: the folder needs a plan.md`,
      '',
      `factory plan new ${id} --name <words> --outcome <sentence>`,
    )
  const planMd = join(planDir, 'plan.md')
  const planBefore = existsSync(planMd) ? await io.readFile(planMd) : null
  await refuseHoldChange(commands, io, { id, before: planBefore, next: files.get('plan.md'), message })
  // every open row of the branch, not only the draft's: a plan.md alone can start any of them
  const before = new Map<string, string>()
  for (const name of existsSync(planDir) ? readdirSync(planDir) : []) {
    if (name.endsWith('.yaml')) before.set(name.replace(/\.yaml$/, ''), await io.readFile(join(planDir, name)))
  }
  const changes = await writeDraft(io, planDir, files, drop)
  // the rows as they were count too: a dropped row, or one that loses its `repo:`, still reaches that repo
  await refuseWorkRows(commands, io, project, [...before.values(), ...changes.rows.values()])
  const wrote = changes.plan || changes.added.length + changes.changed.length + changes.dropped.length > 0
  if (!wrote) return answer(io, format, { project, plan, dryRun, changes, started: [] })

  const legacy = join(tree, 'docs', 'plan.yaml')
  const checked = await checkFolder({
    target: { root, plan: planDir, legacy },
    read: (at) => io.readFile(at),
    legacyRows: await legacyRows(legacy, io),
    project,
  })
  if (checked.problems.length > 0) {
    for (const problem of checked.problems)
      io.err(`${relative(tree, problem.file)}:${problem.line}: ${problem.message}\n`)
    throw usage(`nothing was written: ${checked.problems.length} problem(s) in the plan folder`)
  }
  const had = new Map(
    (await rowsOf(commands, project)).flatMap((row) =>
      row.plan === plan && row.issue ? [[row.key, row.issue] as const] : [],
    ),
  )
  const started = await startedOf(commands, { changes, before, issues: had })
  if (dryRun) return answer(io, format, { project, plan, dryRun, changes, started })

  await commands.must(['git', '-C', tree, 'add', '--all', '--', relative(tree, planDir)])
  const talk = thread ? ['-m', `Talk: ${thread}, ${message ? `message ${message}` : 'own idea'}`] : []
  await commands.must(['git', '-C', tree, 'commit', '--quiet', '-m', `docs(plan): land ${id}`, ...talk])
  await land(commands, project, tree)
  const commit = (await commands.must(['git', '-C', tree, 'rev-parse', 'HEAD'])).trim()

  // the plan is landed: a server that cannot be asked leaves the rest unsaid, never a failed put
  const asked = async <T>(read: () => Promise<T>): Promise<T | null> => {
    try {
      return await read()
    } catch (error) {
      if (!(error instanceof FactoryError)) throw error
      io.err(`plan put: ${error.message}\n`)
      return null
    }
  }
  const filing = await asked(() => fileRows(commands, io, { project, plan, changes, had }))
  const price = await asked(() => priceOf(commands, changes))
  if (thread) await tellChat(commands, io, { thread, message, id, commit, changes, dollars: price?.dollars ?? null })
  return answer(io, format, { project, plan, dryRun, changes, started, commit, filing, price })
}
