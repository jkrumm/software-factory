#!/usr/bin/env bun
/**
 * A zod object schema is compiled when it is built. Built inside a callback over rows it is compiled again for every row:
 * that was 74 % of the CPU of a waiting step's slot ask (Issue 11671). This check refuses, in `apps/server/src`, a
 * `z.object`, `z.strictObject` or `z.looseObject`, or a schema derived from one (`Row.pick`, `.extend`, ...), that runs
 * once per element: inside a callback of an iterating array method or in a loop body, directly or through a function
 * those call or are handed (in this file or imported by a relative path). An iteration at module level runs once at load
 * and passes. Run by `make check`.
 */
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { parseSync } from 'oxc-parser'

const SERVER_SRC = 'apps/server/src'
const BUILDERS = new Set(['object', 'strictObject', 'looseObject'])
/** Methods of a schema that build another object schema; counted on any receiver, since schemas have no naming rule. */
const DERIVERS = new Set(['extend', 'safeExtend', 'pick', 'omit', 'partial', 'required', 'merge'])
const ITERATORS = new Set([
  'map',
  'flatMap',
  'filter',
  'forEach',
  'reduce',
  'reduceRight',
  'some',
  'every',
  'find',
  'findIndex',
  'findLast',
  'findLastIndex',
  'sort',
  'toSorted',
])
const LOOPS = new Set(['ForStatement', 'ForInStatement', 'ForOfStatement', 'WhileStatement', 'DoWhileStatement'])
const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'])

/** The fields of the parser's nodes that are read here. */
interface Node {
  type: string
  start: number
  name?: string
  value?: unknown
  callee?: Node
  object?: Node
  property?: Node
  arguments?: Node[]
  source?: Node
  specifiers?: Node[]
  local?: Node
  imported?: Node
  id?: Node
  init?: Node
  body?: unknown
}

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && typeof (value as Node).type === 'string'

function childrenOf(node: Node): Node[] {
  return Object.values(node).flatMap((value) => (Array.isArray(value) ? value : [value]).filter(isNode))
}

/** What one stretch of code does: the schemas it builds and the functions it names, each with whether it repeats there. */
interface Scope {
  builds: { at: number; repeated: boolean }[]
  uses: { name: string; repeated: boolean }[]
}

interface Module {
  source: string
  /** Code that runs when a named function of the file runs. */
  functions: Map<string, Scope>
  /** Everything inside any function, for the direct findings. */
  inFunctions: Scope
  imports: Map<string, { from: string; name: string }>
}

const emptyScope = (): Scope => ({ builds: [], uses: [] })

const nameOf = (node: unknown): string | undefined =>
  isNode(node) && node.type === 'Identifier' ? node.name : undefined

/** The function arguments of an iterating call, which run once per element. */
function perElement(node: Node): Node[] {
  if (node.type !== 'CallExpression') return []
  const callee = node.callee
  if (callee?.type !== 'MemberExpression') return []
  const method = nameOf(callee.property)
  const args = node.arguments ?? []
  if (method === 'from' && nameOf(callee.object) === 'Array') return args.slice(1, 2)
  return method && ITERATORS.has(method) ? args.slice(0, 1) : []
}

function isBuild(node: Node): boolean {
  if (node.type !== 'CallExpression') return false
  const callee = node.callee
  if (callee?.type !== 'MemberExpression') return false
  const method = nameOf(callee.property) ?? ''
  return nameOf(callee.object) === 'z' ? BUILDERS.has(method) : DERIVERS.has(method)
}

function readModule(file: string, source: string): Module {
  const parsed = parseSync(file, source)
  if (parsed.errors.length > 0) throw new Error(`${file}: ${parsed.errors[0]?.message}`)
  const module: Module = { source, functions: new Map(), inFunctions: emptyScope(), imports: new Map() }

  const walk = (node: Node, scopes: { scope: Scope; repeated: boolean }[], inFunction: boolean): void => {
    if (node.type === 'ImportDeclaration') {
      const from = node.source?.value as string
      for (const specifier of node.specifiers ?? []) {
        const { local: alias, imported } = specifier
        const name = nameOf(alias)
        if (name) module.imports.set(name, { from, name: nameOf(imported) ?? name })
      }
      return
    }
    if (isBuild(node)) for (const s of scopes) s.scope.builds.push({ at: node.start, repeated: s.repeated })
    const callee = node.type === 'CallExpression' ? nameOf(node.callee) : undefined
    if (callee) for (const s of scopes) s.scope.uses.push({ name: callee, repeated: s.repeated })
    const repeating = perElement(node)
    for (const argument of repeating) {
      const name = nameOf(argument)
      if (name) for (const s of scopes) s.scope.uses.push({ name, repeated: true })
    }

    let declared: { name: string; body: Node } | undefined
    if (node.type === 'FunctionDeclaration') {
      const name = nameOf(node.id)
      if (name) declared = { name, body: node }
    } else if (node.type === 'VariableDeclarator' && isNode(node.init) && FUNCTIONS.has(node.init.type)) {
      const name = nameOf(node.id)
      if (name) declared = { name, body: node.init }
    }

    for (const child of childrenOf(node)) {
      let next = scopes
      const loopBody = LOOPS.has(node.type) && child === node.body
      // A loop body and a per-element callback repeat every scope around them.
      if (loopBody || repeating.includes(child)) next = next.map((s) => ({ ...s, repeated: true }))
      let inside = inFunction
      if (FUNCTIONS.has(child.type)) {
        if (!inFunction) next = [...next, { scope: module.inFunctions, repeated: false }]
        inside = true
      }
      if (declared?.body === child) {
        const scope = module.functions.get(declared.name) ?? emptyScope()
        module.functions.set(declared.name, scope)
        next = [...next, { scope, repeated: false }]
      }
      walk(child, next, inside)
    }
  }
  walk(parsed.program, [], false)
  return module
}

async function filesUnder(root: string, dir: string): Promise<string[]> {
  const entries = await readdir(join(root, dir), { withFileTypes: true }).catch(() => [])
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const path = `${dir}/${entry.name}`
      if (entry.isDirectory()) return filesUnder(root, path)
      return /(?<!\.test)\.ts$/.test(entry.name) ? [path] : []
    }),
  )
  return nested.flat()
}

/** One line per schema that is built once per element. */
export async function checkRowSchemas(root: string): Promise<string[]> {
  const modules = new Map<string, Module>()
  for (const file of (await filesUnder(root, SERVER_SRC)).sort()) {
    modules.set(resolve(root, file), readModule(file, await readFile(join(root, file), 'utf8')))
  }
  const found = new Set<string>()
  const report = (path: string, at: number): void => {
    const source = modules.get(path)?.source ?? ''
    const line = source.slice(0, at).split('\n').length
    found.add(`${path.slice(resolve(root).length + 1)}:${line}`)
  }
  const seen = new Set<string>()
  /** Follows a name used in `path` to its function and reports what runs per element there. */
  const follow = (path: string, name: string, repeated: boolean): void => {
    const module = modules.get(path)
    if (!module) return
    const imported = module.imports.get(name)
    if (imported) {
      if (imported.from.startsWith('.')) follow(resolve(dirname(path), imported.from), imported.name, repeated)
      return
    }
    const scope = module.functions.get(name)
    const key = `${path}\0${name}\0${repeated}`
    if (!scope || seen.has(key)) return
    seen.add(key)
    for (const build of scope.builds) if (repeated || build.repeated) report(path, build.at)
    for (const use of scope.uses) follow(path, use.name, repeated || use.repeated)
  }
  for (const [path, module] of modules) {
    for (const build of module.inFunctions.builds) if (build.repeated) report(path, build.at)
    for (const use of module.inFunctions.uses) if (use.repeated) follow(path, use.name, true)
  }
  return [...found]
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .map(
      (place) =>
        `${place}: a zod object schema built once per row; move it to a module constant and parse with that constant`,
    )
}

if (import.meta.main) {
  const problems = await checkRowSchemas(join(import.meta.dir, '..'))
  for (const problem of problems) console.error(problem)
  if (problems.length > 0) process.exit(1)
}
