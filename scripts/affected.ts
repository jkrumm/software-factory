#!/usr/bin/env bun
/**
 * The test files a change can break (`make quick`, scripts/quick.ts). Usage: affected.ts [--base <commit>] [--suite unit|scenarios|e2e]
 * prints them, one a line, and on stderr how many of how many. The base is the merge base with origin/master; committed,
 * uncommitted and untracked files count.
 *
 * Picked: tests that import a changed file (through any chain; from a barrel such as the contract's index only the
 * modules behind the names taken count) or were edited themselves; tests whose `// scans:` line names
 * a changed file; and, as a browser test drives a screen and imports none of it, each tests/e2e file that names a path whose
 * route (with its parent routes) imports a changed Console file. A `// heavy:` test is left out unless its list is hit.
 * A change this cannot place (a dependency, the test setup, a CI file, a file nothing imports or scans) picks everything.
 * A dependency change whose moved packages are all tools no test runs (TOOLS) picks nothing by itself.
 * Each pick has a distance, the nearer the likelier to fail: CI runs the nearest first within its budget (ci-jobs.ts).
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'

export type Tree = {
  files: readonly string[]
  read: (path: string) => string
  /** A changed file as the base had it. Without it a changed barrel is taken whole. */
  before?: (path: string) => string | undefined
}
export const SUITES = ['unit', 'scenarios', 'e2e'] as const
export type Suite = (typeof SUITES)[number]
export type Affected = {
  picked: Record<Suite, string[]>
  all: Record<Suite, string[]>
  /** The changed files that picked a whole suite, with why. */
  everything: string[]
  /** A changed file is one a fault in which breaks each test (CI, the test setup, a migration): no budget trims. */
  whole: boolean
  /** Steps from the change to a test: 0 edited, 1 beside or importing a changed file. A pick not named is farthest. */
  distance: Record<string, number>
}

const CODE = /\.[cm]?[jt]sx?$/
const SOURCE = /^(apps|packages|scripts|tests|integrations)\//
const TEST = /\.(test|spec|e2e)\.[cm]?[jt]sx?$/
const CONSOLE = 'apps/console/src/'
const ROUTES = `${CONSOLE}routes/`
/** They import every screen: a change to one picks nothing by itself. */
const WIRING = new Set(['routeTree.gen.ts', 'router.ts', 'main.tsx'].map((name) => CONSOLE + name))

export function suiteOf(file: string): Suite | undefined {
  // tests/e2e/wide is the nightly walk, no quick check and no pull request runs it
  if (/^tests\/e2e\/[^/]+\.e2e\.ts$/.test(file)) return 'e2e'
  if (!/\.(test|spec)\.[cm]?[jt]sx?$/.test(file)) return undefined
  if (file.startsWith('tests/')) return 'scenarios'
  return SOURCE.test(file) ? 'unit' : undefined
}

/** Read by people or by tools that no test runs. A test that reads one names it in a `// scans:` line. */
const inert = (file: string): boolean =>
  /\.md$|^docs\/|^\.claude\/|^\.basalt\/|(^|\/)(LICENSE|\.gitignore|\.gitattributes)$/.test(file)

/** The schema, the test setup and CI: no import names what they change, and a fault there breaks each test. */
const setsWhole = (file: string): boolean =>
  /(^|\/)(bunfig\.toml|tsconfig[^/]*\.json|Makefile)$|^\.github\/|^apps\/server\/migrations\/|^tests\/support\/|^tests\/e2e\/(playwright\.config\.ts|global-setup\.ts|step\.Dockerfile)$/.test(
    file,
  )

const DEPENDENCIES = /(^|\/)(bun\.lock|package\.json)$/

/** Packages only lint, format and types run: a change that moves nothing else picks no test. */
const TOOLS = /^(basalt-config|@shadcn\/lint|fallow|typescript|@types\/.+)$/
const FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const

type PackageJson = Partial<Record<(typeof FIELDS)[number], Record<string, string>>> & Record<string, unknown>
/** bun.lock: JSON with trailing commas. A package is `[name@version, …, { dependencies }, …]`. */
type Lock = Record<string, unknown> & {
  workspaces: Record<string, PackageJson>
  packages: Record<string, unknown[]>
}

const parseLock = (text: string): Lock => JSON.parse(text.replace(/,(?=\s*[}\]])/g, '')) as Lock

/** A package.json without the versions of the tools. */
const untooled = (pkg: PackageJson): PackageJson => {
  const out: PackageJson = { ...pkg }
  for (const field of FIELDS)
    if (out[field]) out[field] = Object.fromEntries(Object.entries(out[field]).filter(([name]) => !TOOLS.test(name)))
  return out
}

/** Every version of every package of a lock, by name. */
function versions(lock: Lock): Map<string, { ids: Set<string>; needs: string[] }> {
  const found = new Map<string, { ids: Set<string>; needs: string[] }>()
  for (const entry of Object.values(lock.packages)) {
    const id = String(entry[0])
    const name = id.slice(0, id.indexOf('@', 1))
    const held = found.get(name) ?? { ids: new Set<string>(), needs: [] }
    found.set(name, held)
    held.ids.add(JSON.stringify(entry))
    for (const part of entry)
      if (part && typeof part === 'object') {
        const { dependencies, optionalDependencies, peerDependencies } = part as PackageJson
        held.needs.push(...Object.keys({ ...dependencies, ...optionalDependencies }))
        // bun installs a missing peer itself, so no dependency need name it; a tool as a peer stays a tool
        held.needs.push(...Object.keys(peerDependencies ?? {}).filter((peer) => !TOOLS.test(peer)))
      }
  }
  return found
}

/** Whether the lock moved only packages that no dependency outside the tools reaches. */
function lockMovesTools(before: Lock, after: Lock): boolean {
  const rest = ({ packages: _moved, workspaces, ...other }: Lock): string =>
    JSON.stringify([other, Object.entries(workspaces).map(([dir, pkg]) => [dir, untooled(pkg)])])
  if (rest(before) !== rest(after)) return false
  const sides = [versions(before), versions(after)]
  const used = new Set<string>()
  const queue = [before, after].flatMap((lock) =>
    Object.values(lock.workspaces).flatMap((pkg) => FIELDS.flatMap((field) => Object.keys(untooled(pkg)[field] ?? {}))),
  )
  for (let name = queue.pop(); name !== undefined; name = queue.pop()) {
    if (used.has(name)) continue
    used.add(name)
    for (const side of sides) queue.push(...(side.get(name)?.needs ?? []))
  }
  const ids = (side: number, name: string): string => [...(sides[side]?.get(name)?.ids ?? [])].sort().join()
  return [...used].every((name) => ids(0, name) === ids(1, name))
}

/** Whether every changed dependency file moves tools alone. Any doubt (no base, unreadable) is no. */
function toolsAlone(tree: Tree, changed: readonly string[]): boolean {
  return changed
    .filter((file) => DEPENDENCIES.test(file))
    .every((file) => {
      const before = tree.before?.(file)
      if (before === undefined || !tree.files.includes(file)) return false
      try {
        if (file.endsWith('bun.lock')) return lockMovesTools(parseLock(before), parseLock(tree.read(file)))
        const pkg = (text: string): string => JSON.stringify(untooled(JSON.parse(text) as PackageJson))
        return pkg(before) === pkg(tree.read(file))
      } catch {
        return false
      }
    })
}

/** `import … from 'x'` and `export … from 'x'`: the keyword, a `type` mark, what is taken, the quote, the specifier. */
const CLAUSE =
  /(?:^|[\n;])[ \t]*(import|export)\s+(type\s+(?=[\w$*{]))?(\*(?:\s+as\s+[\w$]+)?|\{[^{}]*\}|[\w$]+(?:\s*,\s*(?:\{[^{}]*\}|\*\s+as\s+[\w$]+))?)\s*from\s*(['"])([^'"\n]+)\4/g
const COMMENTS = /\/\*[\s\S]*?\*\/|\/\/.*/g

type Clause = { word: string; typeOnly: boolean; what: string; specifier: string }
const clauses = (source: string): Clause[] =>
  [...source.matchAll(CLAUSE)].map((m) => ({
    word: m[1] ?? '',
    typeOnly: m[2] !== undefined,
    what: m[3] ?? '',
    specifier: m[5] ?? '',
  }))

/** What a barrel hands on, one entry a name or star: the entry and the specifier it comes from. */
const handedOn = (source: string): Map<string, string> =>
  new Map(
    clauses(source.replace(COMMENTS, ''))
      .filter(({ word, typeOnly }) => word === 'export' && !typeOnly)
      .flatMap(({ what, specifier }) =>
        (braced(what)?.map((pair) => pair.join(' ')) ?? [what]).map((item): [string, string] => [
          `${item} ${specifier}`,
          specifier,
        ]),
      ),
  )

/** The values of a `{ a, b as c }` list, as [name there, name here]; undefined for any other form. */
function braced(what: string): [string, string][] | undefined {
  if (!what.startsWith('{')) return undefined
  return what
    .slice(1, -1)
    .replace(COMMENTS, '')
    .split(',')
    .map((part) => part.trim().split(/\s+/))
    .filter((words) => words[0] && !(words[0] === 'type' && words.length % 2 === 0))
    .map((words) => [words[0] ?? '', words.at(-1) ?? ''])
}

type Imports = {
  deps: (file: string) => string[]
  /** The barrels an import was resolved through: they are used, and no test depends on the whole of them. */
  through: ReadonlySet<string>
}

function importsOf(tree: Tree, files: ReadonlySet<string>, changed: ReadonlySet<string>): Imports {
  const transpilers = { ts: new Bun.Transpiler({ loader: 'ts' }), tsx: new Bun.Transpiler({ loader: 'tsx' }) }
  const packages = new Map<string, { dir: string; exports: Record<string, string>; main: string }>()
  for (const file of tree.files)
    if (/^(apps|packages)\/[^/]+\/package\.json$|^tests\/package\.json$/.test(file)) {
      const json = JSON.parse(tree.read(file)) as { name?: string; exports?: Record<string, string>; main?: string }
      if (json.name)
        packages.set(json.name, {
          dir: posix.dirname(file),
          exports: json.exports ?? {},
          main: json.main ?? 'src/index.ts',
        })
    }
  const find = (base: string): string | undefined => {
    for (const end of ['', '.ts', '.tsx', '.mts', '.js', '.json', '/index.ts', '/index.tsx'])
      if (files.has(base + end)) return base + end
    const typed = base.replace(/\.js$/, '.ts')
    return files.has(typed) ? typed : undefined
  }
  const resolve = (from: string, specifier: string): string | undefined => {
    const path = specifier.split('?')[0] ?? ''
    if (path.startsWith('.')) return find(posix.join(posix.dirname(from), path))
    if (path.startsWith('@/')) return find(CONSOLE + path.slice(2))
    const parts = path.split('/')
    const name = parts.slice(0, path.startsWith('@') ? 2 : 1).join('/')
    const found = packages.get(name)
    if (!found) return undefined
    const sub = `.${path.slice(name.length)}`
    const target = found.exports[sub] ?? (sub === '.' ? found.main : sub)
    return find(posix.join(found.dir, target))
  }
  const sourceOf = (file: string): string => tree.read(file).replace(/^#!.*/, '')
  const transpiler = (file: string) => transpilers[file.endsWith('x') ? 'tsx' : 'ts']

  type Module = { barrel: boolean; named: Map<string, [string, string]>; stars: string[] }
  /**
   * Whether a changed barrel may have pointed a name elsewhere: an entry it lost, or one it gained from an unchanged
   * file. Whoever takes a name from it then depends on all of it, as its module behind that name says nothing.
   */
  const repointed = (file: string, source: string): boolean => {
    if (!changed.has(file)) return false
    const before = tree.before?.(file)
    if (before === undefined) return true
    const old = handedOn(before)
    const now = handedOn(source)
    // any lost entry may leave its name to another line; a gained one is followed to its file, which must have changed
    return (
      [...old.keys()].some((entry) => !now.has(entry)) ||
      [...now].some(
        ([entry, specifier]) =>
          !old.has(entry) && !changed.has(resolve(file, specifier) ?? posix.join(posix.dirname(file), specifier)),
      )
    )
  }
  const modules = new Map<string, Module>()
  const moduleOf = (file: string): Module => {
    let found = modules.get(file)
    if (found) return found
    const raw = sourceOf(file)
    const source = raw.replace(COMMENTS, '')
    found = { barrel: false, named: new Map(), stars: [] }
    modules.set(file, found)
    if (!CODE.test(file)) return found
    for (const { word, what, specifier } of clauses(source)) {
      const target = word === 'export' ? resolve(file, specifier) : undefined
      if (!target) continue
      const namespace = /^\*\s+as\s+([\w$]+)$/.exec(what)?.[1]
      if (what === '*') found.stars.push(target)
      else if (namespace) found.named.set(namespace, [target, '*'])
      else for (const [there, here] of braced(what) ?? []) found.named.set(here, [target, there])
    }
    // a barrel holds `export … from` and nothing else: whoever takes a name from it runs no code of its own
    found.barrel =
      found.stars.length + found.named.size > 0 && /^[\s;]*$/.test(source.replace(CLAUSE, '')) && !repointed(file, raw)
    return found
  }
  const exported = new Map<string, Set<string>>()
  const own = (file: string): Set<string> => {
    let names = exported.get(file)
    if (!names)
      exported.set(file, (names = new Set(CODE.test(file) ? transpiler(file).scan(sourceOf(file)).exports : [])))
    return names
  }
  const has = (file: string, name: string, seen = new Set<string>()): boolean => {
    if (seen.has(file)) return false
    seen.add(file)
    const { named, stars } = moduleOf(file)
    return own(file).has(name) || named.has(name) || stars.some((star) => has(star, name, seen))
  }
  /** The module behind a name taken from `file`, through any barrels, which are added to `passed`. */
  const defining = (file: string, name: string, passed: string[]): string | undefined => {
    const { barrel, named, stars } = moduleOf(file)
    if (!barrel || name === '*') return file
    if (passed.includes(file)) return undefined
    passed.push(file)
    const again = named.get(name)
    if (again) return defining(again[0], again[1], passed)
    const star = stars.find((target) => has(target, name))
    return star && defining(star, name, passed)
  }

  const through = new Set<string>()
  /**
   * What an import of `target` depends on: for a barrel, only the modules behind the names taken. Any form this cannot
   * read (a namespace, a default, `import()`, a name the barrel no longer has) depends on all of it.
   */
  const taken = (source: string, specifier: string, target: string): string[] => {
    if (!moduleOf(target).barrel) return [target]
    const found = clauses(source).filter((clause) => clause.specifier === specifier)
    const mentioned = source.split(`'${specifier}'`).length + source.split(`"${specifier}"`).length - 2
    if (found.length !== mentioned) return [target]
    const behind = new Set<string>()
    const passed = new Set<string>()
    for (const { typeOnly, what } of found) {
      if (typeOnly) continue
      const names = braced(what)
      if (!names) return [target]
      for (const [name] of names) {
        const path: string[] = []
        const module = defining(target, name, path)
        if (!module) return [target]
        behind.add(module)
        for (const barrel of path) passed.add(barrel)
      }
    }
    for (const barrel of passed) through.add(barrel)
    return [...behind]
  }

  const memo = new Map<string, string[]>()
  const deps = (file: string): string[] => {
    let found = memo.get(file)
    if (!found) {
      found = []
      if (CODE.test(file)) {
        const source = sourceOf(file)
        // a barrel depends on all it hands on, for the imports that take all of it
        const { barrel } = moduleOf(file)
        for (const { path } of transpiler(file).scanImports(source)) {
          const target = resolve(file, path)
          if (target) found.push(...(barrel ? [target] : taken(source, path, target)))
        }
      }
      memo.set(file, found)
    }
    return found
  }
  return { deps, through }
}

function closure(from: string, deps: (file: string) => string[], stop: ReadonlySet<string>): Set<string> {
  const seen = new Set([from])
  const queue = [from]
  for (let file = queue.pop(); file; file = queue.pop())
    for (const dep of deps(file))
      if (!seen.has(dep) && !stop.has(dep)) {
        seen.add(dep)
        queue.push(dep)
      }
  return seen
}

/** A route file as the path it serves, `*` for a parameter. */
const segments = (route: string): string[] =>
  route
    .slice(ROUTES.length)
    .replace(/\.tsx?$/, '')
    .split(/[./]/)
    .filter((part) => !part.startsWith('_') && part !== 'index' && part !== 'route')
    .map((part) => (part.startsWith('$') ? '*' : part.replace(/_$/, '')))

const QUOTED = /(['"`])((?:\$\{[^}\n]*\}|(?!\1)[^\n])*?)\1/g

/** The paths a test file names: its quoted strings that start with `/`, a `${…}` standing for one segment. */
function visited(source: string): string[][] {
  const paths: string[][] = []
  for (const match of source.matchAll(QUOTED)) {
    // a separator handed to a string method is no address
    if (
      /(split|join|replace|replaceAll|includes|startsWith|endsWith|indexOf|lastIndexOf)\($/.test(
        source.slice(0, match.index),
      )
    )
      continue
    const text = (match[2] ?? '').replace(/^\$\{[^}]*\}(?=\/)/, '')
    if (!text.startsWith('/') || text.includes(' ')) continue
    // a bare `/` is also a key, a request and a link's target: the first page only where it is opened
    if (text === '/' && !/(goto\(|open\(page, |path\??: |path = )$/.test(source.slice(0, match.index))) continue
    const path = text.replace(/\$\{[^}]*\}/g, '*').split(/[?#]/)[0] ?? ''
    paths.push(path.split('/').filter(Boolean))
  }
  return paths
}

/** Each browser test with the screens whose paths it names and the Console files behind them. */
function screens(
  tree: Tree,
  tests: string[],
  deps: (file: string) => string[],
): Map<string, { routes: Set<string>; held: Set<string> }> {
  const routes = tree.files.filter((f) => f.startsWith(ROUTES) && CODE.test(f) && !/\/__root\.|\.test\./.test(f))
  const held = new Map(routes.map((route) => [route, closure(route, deps, WIRING)]))
  // What only the root layout holds (the shell, the palette) is on every screen: the first page stands for them.
  const index = routes.find((route) => route === `${ROUTES}index.tsx`)
  const elsewhere = new Set([...held.values()].flatMap((files) => [...files]))
  const root = tree.files.find((file) => file === `${ROUTES}__root.tsx`)
  if (index && root)
    for (const file of closure(root, deps, WIRING)) if (!elsewhere.has(file)) held.get(index)?.add(file)

  const map = new Map<string, { routes: Set<string>; held: Set<string> }>()
  for (const test of tests) {
    const sources = [test, ...deps(test).filter((dep) => dep.endsWith('-suite.ts'))]
    const opened = new Set<string>()
    for (const path of sources.flatMap((source) => visited(tree.read(source)))) {
      const matching = routes.filter((route) => {
        const pattern = segments(route)
        return (
          !route.endsWith('/_reading.tsx') &&
          pattern.length === path.length &&
          pattern.every((part, i) => part === '*' || part === path[i])
        )
      })
      const exact = matching.filter((route) => segments(route).join('/') === path.join('/'))
      for (const route of exact.length > 0 ? exact : matching) opened.add(route)
    }
    for (const route of opened) {
      const parts = route.slice(ROUTES.length, -'.tsx'.length).split('.')
      for (let i = 1; i < parts.length; i++) {
        const parent = `${ROUTES}${parts.slice(0, i).join('.')}.tsx`
        if (held.has(parent)) opened.add(parent)
      }
    }
    map.set(test, { routes: opened, held: new Set([...opened].flatMap((route) => [...(held.get(route) ?? [])])) })
  }
  return map
}

const marked = (source: string, mark: 'scans' | 'heavy'): string[] =>
  [...source.matchAll(new RegExp(`^// ${mark}: (.*)$`, 'gm'))].flatMap((m) => (m[1] ?? '').trim().split(/\s+/))

/** A git pathspec as far as the `// scans:` lines use it: a file, a directory, or a glob whose `*` crosses `/`. */
export function matches(spec: string, file: string): boolean {
  const plain = spec.replace(/\/$/, '')
  if (file === plain || file.startsWith(`${plain}/`)) return true
  if (!plain.includes('*')) return false
  const pattern = plain.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')
  return new RegExp(`^${pattern}$`).test(file)
}

export function affected(tree: Tree, changed: readonly string[]): Affected {
  const files = new Set(tree.files)
  const { deps, through } = importsOf(tree, files, new Set(changed))
  const all: Affected['all'] = { unit: [], scenarios: [], e2e: [] }
  for (const file of tree.files) {
    const suite = suiteOf(file)
    if (suite) all[suite].push(file)
  }
  const tests = SUITES.flatMap((suite) => all[suite])

  const users = new Map<string, string[]>()
  for (const file of tree.files)
    if (SOURCE.test(file))
      for (const dep of deps(file)) {
        const list = users.get(dep)
        if (list) list.push(file)
        else users.set(dep, [file])
      }
  // breadth first: a file's depth is the fewest imports between it and the change
  const depth = new Map(changed.map((file) => [file, 0]))
  const queue = [...changed]
  for (const file of queue) {
    const next = (depth.get(file) ?? 0) + 1
    for (const user of users.get(file) ?? [])
      if (!depth.has(user)) {
        depth.set(user, next)
        queue.push(user)
      }
  }
  const picked = new Set(tests.filter((test) => depth.has(test)))
  const distance: Record<string, number> = {}
  const near = (test: string, steps: number): void => {
    distance[test] = Math.min(distance[test] ?? steps, steps)
  }
  for (const test of picked) near(test, depth.get(test) ?? 0)
  const stem = (file: string): string => posix.basename(file).replace(/(\.(test|spec|e2e))?\.[cm]?[jt]sx?$/, '')
  const stems = new Set(changed.filter((file) => CODE.test(file)).map(stem))
  for (const test of picked) if (stems.has(stem(test))) near(test, 1)

  const scanned = new Set<string>()
  const left = new Set<string>()
  for (const test of tests) {
    const source = tree.read(test)
    for (const spec of marked(source, 'scans'))
      for (const file of changed)
        if (matches(spec, file)) {
          picked.add(test)
          scanned.add(file)
          near(test, spec === file ? 1 : 2)
        }
    const [list] = marked(source, 'heavy')
    if (list && files.has(list) && !changed.includes(test)) {
      const specs = [
        list,
        ...tree
          .read(list)
          .split('\n')
          .filter((line) => line.trim() && !line.startsWith('#')),
      ]
      if (!changed.some((file) => specs.some((spec) => matches(spec.trim(), file)))) left.add(test)
    }
  }

  const screen = changed.filter((file) => file.startsWith(CONSOLE) && !WIRING.has(file))
  if (screen.length > 0)
    for (const [test, { routes, held }] of screens(tree, all.e2e, deps))
      if (screen.some((file) => held.has(file))) {
        picked.add(test)
        for (const route of routes) {
          const steps = depth.get(route)
          if (steps !== undefined) near(test, steps + 1)
        }
      }

  // A browser test reaches a route by its path, and a deleted route file is in no route list to match it.
  if (changed.some((file) => file.startsWith(ROUTES) && !files.has(file) && !TEST.test(file)))
    for (const test of all.e2e) picked.add(test)

  const everything: string[] = []
  const tools = toolsAlone(tree, changed)
  for (const file of changed) {
    if (setsWhole(file)) everything.push(`${file}: test setup, schema or CI`)
    else if (DEPENDENCIES.test(file)) {
      if (!tools) everything.push(`${file}: dependencies`)
    }
    // A deleted source file is no unknown (whoever imported it changed with it), a test file is its own, and
    // main.tsx, which nothing imports, picks nothing like the rest of the wiring.
    else if (
      !inert(file) &&
      !scanned.has(file) &&
      !users.has(file) &&
      !through.has(file) &&
      !WIRING.has(file) &&
      !TEST.test(file) &&
      !(SOURCE.test(file) && CODE.test(file) && !files.has(file))
    )
      everything.push(`${file}: nothing imports or scans it`)
  }
  const out = (suite: Suite): string[] =>
    everything.length > 0 ? all[suite] : all[suite].filter((test) => picked.has(test) && !left.has(test))
  return {
    picked: { unit: out('unit'), scenarios: out('scenarios'), e2e: out('e2e') },
    all,
    everything,
    whole: changed.some(setsWhole),
    distance,
  }
}

function git(args: string[]): string {
  const run = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`)
  return run.stdout
}

/**
 * The working tree against `base` (by default the merge base with origin/master). `tracked` leaves untracked files out:
 * CI's checkout holds the base's copy of the scripts beside the tree.
 */
export function affectedHere(
  base = git(['merge-base', 'HEAD', 'origin/master']).trim(),
  { tracked = false }: { tracked?: boolean } = {},
): Affected {
  const list = (args: string[]): string[] => git(args).split('\0').filter(Boolean)
  const untracked = tracked ? [] : list(['ls-files', '-z', '--others', '--exclude-standard'])
  const deleted = new Set(list(['ls-files', '-z', '--deleted']))
  const changed = [...list(['diff', '-z', '--name-only', '--no-renames', base]), ...untracked]
  const files = [...list(['ls-files', '-z']), ...untracked].filter((file) => !deleted.has(file))
  const inBase = new Set(list(['ls-tree', '-r', '-z', '--name-only', base]))
  const before = (path: string): string | undefined => (inBase.has(path) ? git(['show', `${base}:${path}`]) : undefined)
  return affected({ files, read: (path) => readFileSync(path, 'utf8'), before }, changed)
}

export const counts = ({ picked, all }: Affected): string =>
  SUITES.map((suite) => `${suite} ${picked[suite].length} of ${all[suite].length}`).join(', ')

if (import.meta.main) {
  const flag = (name: string): string | undefined => {
    const at = process.argv.indexOf(name)
    return at < 0 ? undefined : process.argv[at + 1]
  }
  process.chdir(git(['rev-parse', '--show-toplevel']).trim())
  const result = affectedHere(flag('--base'))
  const only = flag('--suite')
  for (const suite of SUITES)
    if (!only || only === suite) for (const file of result.picked[suite]) process.stdout.write(`${file}\n`)
  for (const why of result.everything) process.stderr.write(`everything: ${why}\n`)
  process.stderr.write(`${counts(result)} test files\n`)
  // imported here: ci-jobs.ts reads this module's types, and only this command asks what CI would leave
  const { planJobs, leftWords } = await import('./ci-jobs.ts')
  const { left } = await planJobs({ root: '.', ...result })
  const words = leftWords(left)
  if (words) process.stderr.write(`${words}\n`)
}
