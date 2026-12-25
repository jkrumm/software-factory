import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { EXIT_TIMEOUT, withStderr } from '../../process.ts'
import type { Checkout, FixEntry, Landing } from '../../../domains/hygiene/hygiene-model.ts'
import { MAX_EVIDENCE_LINES } from '../../../domains/hygiene/hygiene-model.ts'
import type { DependencyHold } from '@software-factory/contract/project'
import type { UpgradeRow } from '../../../domains/hygiene/upgrades.ts'
import { originDefault } from '../checkout.ts'
import { BEHIND, exec, gitOut, gitTry, type Tools } from '../git.ts'
import { type Released, bunPlan } from '../probes/deps.ts'
import { installed } from '../probes/toolrun.ts'
import { SECTIONS, type Section, type Workspace, workspaceNamed, workspaces } from '../probes/workspaces.ts'
import { type CiWait, landByPullRequest, mergeMethod } from './landing.ts'

const KEY = 'deps'
const ADD_TIMEOUT_MS = 10 * 60_000
const GIT_TIMEOUT_MS = 90_000
/** The gate waits for a slot (up to `factory slot run`'s own limit) and then runs: a CLI helper's limit, not an agent's. */
const CHECK_TIMEOUT_MS = 100 * 60_000
/** `factory slot run` ends with this when no slot came in time (sysexits `EX_TEMPFAIL`): the check did not run. */
const EX_TEMPFAIL = 75
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, 'g')

const FLAG: Record<Section, string[]> = {
  dependencies: [],
  devDependencies: ['--dev'],
  optionalDependencies: ['--optional'],
}

const tailOf = (text: string, lines = MAX_EVIDENCE_LINES): string[] =>
  text
    .replace(ANSI, '')
    .split('\n')
    .map((line) => line.trim().slice(0, 240))
    .filter(Boolean)
    .slice(-lines)

interface Bump {
  row: UpgradeRow
  workspace: Workspace
  section: Section
  /** the repo writes this dependency as an exact version (no range): the bump keeps it so */
  exact: boolean
}

/** Where a workspace's `package.json` declares a package and how: an exact version or a caret range. A tilde, a tag, a catalog or a URL is not ours to rewrite. */
function declaredAs(workspace: Workspace, row: UpgradeRow): Bump | undefined {
  for (const section of SECTIONS) {
    const spec = (workspace.pkg[section] as Record<string, unknown> | undefined)?.[row.name]
    if (typeof spec !== 'string') continue
    if (/^\d/.test(spec)) return { row, workspace, section, exact: true }
    if (spec.startsWith('^')) return { row, workspace, section, exact: false }
    return undefined
  }
  return undefined
}

/**
 * A row past an exact peer pin moves only beside its pinner: one the script does not write (a major, no release date, a
 * range style that is a lead's) would leave the pinned package to break the pin alone.
 */
function besidePinners(bumps: Bump[]): Bump[] {
  const names = new Set(bumps.map((bump) => bump.row.name))
  const kept = bumps.filter((bump) => (bump.row.pins ?? []).every((pin) => names.has(pin.by)))
  return kept.length === bumps.length ? kept : besidePinners(kept)
}

/**
 * Puts the caret back on the ranges `bun add --exact` wrote. `bun add name@^version` would resolve to the newest version in
 * the range, past the cooldown and past a held version; a range rewritten afterwards keeps the locked one through the
 * `bun install` that follows. True when a `package.json` changed.
 */
function restoreCarets(path: string, bumps: readonly Bump[]): boolean {
  let changed = false
  for (const bump of bumps.filter((item) => !item.exact)) {
    const file = join(path, bump.workspace.dir, 'package.json')
    const text = readFileSync(file, 'utf8')
    const pkg = JSON.parse(text) as Partial<Record<Section, Record<string, string>>>
    const section = pkg[bump.section]
    if (section?.[bump.row.name] !== bump.row.latest) continue
    section[bump.row.name] = `^${bump.row.latest}`
    const indent = /^([ \t]+)"/m.exec(text)?.[1] ?? 2
    writeFileSync(file, `${JSON.stringify(pkg, null, indent)}${text.endsWith('\n') ? '\n' : ''}`)
    changed = true
  }
  return changed
}

const checkTarget = (makefile: string): 'check-fast' | 'check' | undefined =>
  /^check-fast:/m.test(makefile) ? 'check-fast' : /^check:/m.test(makefile) ? 'check' : undefined

const skip = (detail: string): FixEntry[] => [{ key: KEY, outcome: 'skipped', detail }]
const fail = (detail: string, output?: string[]): FixEntry[] => [
  { key: KEY, outcome: 'failed', detail, ...(output?.length ? { output } : {}) },
]

/**
 * The scripted fix of the `deps` probe, for `bun`: every PATCH, in the root's or a workspace's `package.json`, that is past
 * its cooldown (the probe's own plan: 7 days, release date known, not held back by bun's own age gate) is set with
 * `bun add --exact name@version` in that package's directory (a caret range gets its caret back), the repo's check runs in a
 * test slot, and on green one commit is pushed to the default branch. Nothing is pushed on red. A minor, a major (a version
 * `basalt-server` holds included), a runtime pin, a version still in its cooldown and any range style but exact and caret
 * stay with a lead, who reads the release notes first (`procedureLines`): a bump is never taken blind. A repo
 * that ships by push gets the commit on its default branch; one that ships by pull request gets it through `landByPullRequest`
 * (the merge window, the pull request, its CI, the guard, the merge). The probe, run again, says whether the finding is still
 * past its bar.
 */
export async function fixDeps(
  tools: Tools,
  checkout: Checkout,
  input: {
    landing: Landing
    released: Released
    now: Date
    holds?: readonly DependencyHold[]
    project?: string
    ciWorkflow: string
    wait?: CiWait
  },
): Promise<FixEntry[]> {
  const { path } = checkout
  const locks = (await gitOut(tools, path, ['ls-files', '--', 'bun.lock', 'bun.lockb']).catch(() => '')).trim()
  // The `deps` probe reads any package.json as bun's; a script that rewrites it must be sure bun owns the lockfile.
  if (!locks) return skip('no bun.lock is tracked: this is not a bun repo, a lead bumps it')
  const slot = tools.slot[0]
  if (!slot || !installed(slot))
    return skip(`no \`${slot ?? 'slot command'}\` on the PATH: the check needs a test slot`)
  let target: ReturnType<typeof checkTarget>
  try {
    JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'))
    target = checkTarget(readFileSync(join(path, 'Makefile'), 'utf8'))
  } catch {
    return skip('no readable package.json or Makefile in the checkout')
  }
  if (!target) return skip('no check or check-fast target in the Makefile')
  // Asked before any work: a repo gh cannot read (not signed in, not GitHub) or that allows no merge method is a lead's.
  const method = input.landing === 'pr' ? await mergeMethod(tools, path) : undefined
  if (input.landing === 'pr' && !method)
    return skip('gh cannot read this repo or it allows no merge method: a lead lands the bump')
  if (input.landing === 'pr' && !input.project)
    return skip('no project name for the merge window: a lead lands the bump')

  const read = await bunPlan(tools, path, input.released, input.now, input.holds)
  if (typeof read === 'string') return fail(read)
  const ready = read.plan.batches.flatMap((batch) =>
    batch.kind === 'runtime' ? [] : batch.rows.filter((row) => row.size === 'patch'),
  )
  const all = await workspaces(tools, path)
  const bumps = besidePinners(
    ready.flatMap((row) =>
      row.releasedAt
        ? (read.where.get(row) ?? []).flatMap((name) => {
            const workspace = workspaceNamed(all, name)
            return workspace ? (declaredAs(workspace, row) ?? []) : []
          })
        : [],
    ),
  )
  if (!bumps.length) return []

  // one `bun add` per workspace and section
  const groups = new Map<string, Bump[]>()
  for (const bump of bumps) {
    const id = `${bump.workspace.dir}:${bump.section}`
    groups.set(id, [...(groups.get(id) ?? []), bump])
  }
  for (const group of groups.values()) {
    const [first] = group
    if (!first) continue
    const add = await exec(
      withStderr([
        tools.bun,
        'add',
        ...FLAG[first.section],
        '--exact',
        ...group.map((bump) => `${bump.row.name}@${bump.row.latest}`),
      ]),
      ADD_TIMEOUT_MS,
      join(path, first.workspace.dir),
    )
    if (add.exitCode !== 0) {
      return fail(
        add.exitCode === EXIT_TIMEOUT ? 'bun add did not finish' : `bun add failed (exit ${add.exitCode})`,
        tailOf(add.stdout),
      )
    }
  }
  if (restoreCarets(path, bumps)) {
    const sync = await exec(withStderr([tools.bun, 'install']), ADD_TIMEOUT_MS, path)
    if (sync.exitCode !== 0) {
      return fail(
        sync.exitCode === EXIT_TIMEOUT ? 'bun install did not finish' : `bun install failed (exit ${sync.exitCode})`,
        tailOf(sync.stdout),
      )
    }
  }
  // Staged before the check: a check that rewrites files (a formatter) must not put its changes into the commit.
  await gitOut(tools, path, ['add', '-u'])
  const staged = await exec(withStderr([tools.git, 'diff', '--cached', '--name-only']), GIT_TIMEOUT_MS, path)
  if (staged.exitCode !== 0 || !staged.stdout.trim()) {
    return fail('bun add changed no file: the versions were refused (the release-age gate) or are in already')
  }

  // a package in several workspaces is named once
  const names = [...new Set(bumps.map((bump) => bump.row.name))]
  const steps = [...new Set(bumps.map(({ row }) => `- ${row.name} ${row.current} -> ${row.latest} (${row.size})`))]

  const started = Date.now()
  const check = await exec(withStderr([...tools.slot, tools.make, target]), CHECK_TIMEOUT_MS, path)
  const seconds = Math.round((Date.now() - started) / 1000)
  if (check.exitCode === EX_TEMPFAIL) {
    return [{ key: KEY, outcome: 'deferred', detail: 'no test slot came in time: asked again at the next pass' }]
  }
  if (check.exitCode !== 0) {
    return fail(
      check.exitCode === EXIT_TIMEOUT
        ? `make ${target} with the bumps did not finish in ${CHECK_TIMEOUT_MS / 60_000} min`
        : `make ${target} is red with the bumps (exit ${check.exitCode}, ${seconds}s): ${names.join(', ')}`,
      tailOf(check.stdout),
    )
  }

  const message = [
    `chore(deps): bump ${names.length} patch package${names.length === 1 ? '' : 's'}`,
    '',
    ...steps,
    '',
    `Checked with make ${target} in a test slot; released at least 7 days ago.`,
  ].join('\n')
  const commit = await exec(withStderr([tools.git, 'commit', '-q', '--no-verify', '-m', message]), GIT_TIMEOUT_MS, path)
  if (commit.exitCode !== 0) return fail(`git commit failed (exit ${commit.exitCode})`, tailOf(commit.stdout))
  const branch = (await originDefault(tools, path))?.replace(/^origin\//, '')
  if (!branch) return fail('no origin default branch to push to')
  const shortNames = `${names.length} package${names.length === 1 ? '' : 's'} (${names.slice(0, 6).join(', ')}${names.length > 6 ? ', …' : ''})`

  if (input.landing === 'pr' && method && input.project) {
    const [title = '', ...rest] = message.split('\n')
    const landed = await landByPullRequest({
      tools,
      cwd: path,
      project: input.project,
      base: branch,
      ciWorkflow: input.ciWorkflow,
      method,
      title,
      body: rest.join('\n').trim(),
      ...(input.wait ? { wait: input.wait } : {}),
    })
    if (landed.kind === 'merged') {
      return [
        {
          key: KEY,
          outcome: 'fixed',
          detail: `bumped ${shortNames}, make ${target} green in ${seconds}s, CI green, merged pull request #${landed.number} (${landed.method}) into ${branch}; the repo's next ship deploys it`,
        },
      ]
    }
    return [
      {
        key: KEY,
        outcome: landed.kind,
        detail: landed.detail,
        ...('output' in landed && landed.output?.length ? { output: landed.output } : {}),
      },
    ]
  }

  // the checked sha, not HEAD: a pre-push hook runs after git started and can commit onto the branch
  const head = (await gitTry(tools, path, ['rev-parse', 'HEAD']))?.trim()
  if (!head) return fail('git rev-parse HEAD failed')
  const push = await exec(
    withStderr(['env', 'LC_ALL=C', tools.git, 'push', '-q', 'origin', `${head}:refs/heads/${branch}`]),
    GIT_TIMEOUT_MS,
    path,
  )
  if (push.exitCode !== 0) {
    if (BEHIND.test(push.stdout))
      return [{ key: KEY, outcome: 'deferred', detail: `${branch} moved: asked again at the next pass` }]
    return fail(
      push.exitCode === EXIT_TIMEOUT
        ? 'git push did not finish'
        : `git push to ${branch} was refused (exit ${push.exitCode})`,
      tailOf(push.stdout),
    )
  }
  const sha = (await gitOut(tools, path, ['rev-parse', '--short', head])).trim()
  return [
    {
      key: KEY,
      outcome: 'fixed',
      detail: `bumped ${shortNames}, make ${target} green in ${seconds}s, pushed ${sha} to ${branch}`,
    },
  ]
}
