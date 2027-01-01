#!/usr/bin/env bun
/**
 * The test files a change can break (`make quick`, scripts/quick.ts). Usage: affected.ts [--base <commit>] [--suite unit|scenarios|e2e]
 * prints them, one a line, and on stderr how many of how many. The base is the merge base with origin/master; committed,
 * uncommitted and untracked files count.
 *
 * Picked: tests that import a changed file (through any chain) or were edited themselves; tests whose `// scans:` line names
 * a changed file; and, as a browser test drives a screen and imports none of it, each tests/e2e file that names a path whose
 * route (with its parent routes) imports a changed Console file. A `// heavy:` test is left out unless its list is hit.
 * A change this cannot place (a lockfile, the test setup, a CI file, a file nothing imports or scans) picks everything.
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'

export type Tree = { files: readonly string[]; read: (path: string) => string }
export const SUITES = ['unit', 'scenarios', 'e2e'] as const
export type Suite = (typeof SUITES)[number]
export type Affected = {
  picked: Record<Suite, string[]>
  all: Record<Suite, string[]>
  /** The changed files that picked a whole suite, with why. */
  everything: string[]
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

/** The dependencies, the schema, the test setup and CI: no import names what they change. */
const setsEverything = (file: string): boolean =>
  /(^|\/)(bun\.lock|package\.json|bunfig\.toml|tsconfig[^/]*\.json|Makefile)$|^\.github\/|^apps\/server\/migrations\/|^tests\/support\/|^tests\/e2e\/(playwright\.config\.ts|global-setup\.ts|step\.Dockerfile)$/.test(
    file,
  )

function importsOf(tree: Tree, files: ReadonlySet<string>): (file: string) => string[] {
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
  const memo = new Map<string, string[]>()
  return (file) => {
    let deps = memo.get(file)
    if (!deps) {
      deps = []
      if (CODE.test(file)) {
        const source = tree.read(file).replace(/^#!.*/, '')
        for (const { path } of transpilers[file.endsWith('x') ? 'tsx' : 'ts'].scanImports(source)) {
          const target = resolve(file, path)
          if (target) deps.push(target)
        }
      }
      memo.set(file, deps)
    }
    return deps
  }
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

/** Each browser test with the Console files behind the screens whose paths it names. */
function screens(tree: Tree, tests: string[], deps: (file: string) => string[]): Map<string, Set<string>> {
  const routes = tree.files.filter((f) => f.startsWith(ROUTES) && CODE.test(f) && !/\/__root\.|\.test\./.test(f))
  const held = new Map(routes.map((route) => [route, closure(route, deps, WIRING)]))
  // What only the root layout holds (the shell, the palette) is on every screen: the first page stands for them.
  const index = routes.find((route) => route === `${ROUTES}index.tsx`)
  const elsewhere = new Set([...held.values()].flatMap((files) => [...files]))
  const root = tree.files.find((file) => file === `${ROUTES}__root.tsx`)
  if (index && root)
    for (const file of closure(root, deps, WIRING)) if (!elsewhere.has(file)) held.get(index)?.add(file)

  const map = new Map<string, Set<string>>()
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
    map.set(test, new Set([...opened].flatMap((route) => [...(held.get(route) ?? [])])))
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
  const deps = importsOf(tree, files)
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
  const reached = new Set(changed)
  const queue = [...changed]
  for (let file = queue.pop(); file !== undefined; file = queue.pop())
    for (const user of users.get(file) ?? [])
      if (!reached.has(user)) {
        reached.add(user)
        queue.push(user)
      }
  const picked = new Set(tests.filter((test) => reached.has(test)))

  const scanned = new Set<string>()
  const left = new Set<string>()
  for (const test of tests) {
    const source = tree.read(test)
    for (const spec of marked(source, 'scans'))
      for (const file of changed)
        if (matches(spec, file)) {
          picked.add(test)
          scanned.add(file)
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
    for (const [test, held] of screens(tree, all.e2e, deps)) if (screen.some((file) => held.has(file))) picked.add(test)

  // A browser test reaches a route by its path, and a deleted route file is in no route list to match it.
  if (changed.some((file) => file.startsWith(ROUTES) && !files.has(file) && !TEST.test(file)))
    for (const test of all.e2e) picked.add(test)

  const everything: string[] = []
  for (const file of changed) {
    if (setsEverything(file)) everything.push(`${file}: dependencies, test setup or CI`)
    // A deleted source file is no unknown (whoever imported it changed with it), a test file is its own, and
    // main.tsx, which nothing imports, picks nothing like the rest of the wiring.
    else if (
      !inert(file) &&
      !scanned.has(file) &&
      !users.has(file) &&
      !WIRING.has(file) &&
      !TEST.test(file) &&
      !(SOURCE.test(file) && CODE.test(file) && !files.has(file))
    )
      everything.push(`${file}: nothing imports or scans it`)
  }
  const out = (suite: Suite): string[] =>
    everything.length > 0 ? all[suite] : all[suite].filter((test) => picked.has(test) && !left.has(test))
  return { picked: { unit: out('unit'), scenarios: out('scenarios'), e2e: out('e2e') }, all, everything }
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
  return affected({ files, read: (path) => readFileSync(path, 'utf8') }, changed)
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
}
