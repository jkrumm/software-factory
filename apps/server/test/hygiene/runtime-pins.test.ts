import { expect, test } from 'bun:test'
import {
  imagePins,
  latestRelease,
  miseToolPins,
  packageManagerPins,
  type Release,
  toolVersionsPins,
  versionFilePins,
  workflowPins,
} from '../../src/adapters/hygiene/probes/runtime-pins.ts'

const brief = (pins: ReturnType<typeof workflowPins>) =>
  pins.map((p) => `${p.runtime} ${p.current} [${p.floating ? 'floating' : 'exact'}] ${p.at}`)

test('packageManager: bun only, the build hash is dropped, the file is named', () => {
  expect(brief(packageManagerPins('{"packageManager":"bun@1.4.3"}', 'package.json'))).toEqual([
    'bun 1.4.3 [exact] package.json: packageManager',
  ])
  expect(packageManagerPins('{"packageManager":"bun@1.4.3+sha512.abc"}', 'apps/a/package.json')[0]).toMatchObject({
    version: '1.4.3',
    at: 'apps/a/package.json: packageManager',
  })
  expect(packageManagerPins('{"packageManager":"pnpm@9.1.0"}', 'package.json')).toEqual([])
  expect(packageManagerPins('{"name":"x"}', 'package.json')).toEqual([])
  expect(packageManagerPins('not json', 'package.json')).toEqual([])
})

test('version files: .bun-version, .nvmrc and .node-version; a comment and a blank line are skipped', () => {
  expect(brief(versionFilePins('1.4.2\n', '.bun-version'))).toEqual(['bun 1.4.2 [exact] .bun-version'])
  expect(brief(versionFilePins('# node\n\nv22.11.0\n', 'web/.nvmrc'))).toEqual(['node v22.11.0 [exact] web/.nvmrc'])
  expect(brief(versionFilePins('22\n', '.node-version'))).toEqual(['node 22 [floating] .node-version'])
  expect(brief(versionFilePins('lts/*\n', '.nvmrc'))).toEqual(['node lts/* [floating] .nvmrc'])
  // a codename names a line this probe has no table for
  expect(versionFilePins('lts/iron\n', '.nvmrc')).toEqual([])
})

test('.tool-versions: bun and node (nodejs), the first of several versions', () => {
  expect(
    brief(toolVersionsPins('# c\nbun 1.4.2\nnodejs 22.11.0 20.1.0\npython 3.12\nnode 22 # lts\n', '.tool-versions')),
  ).toEqual([
    'bun 1.4.2 [exact] .tool-versions',
    'node 22.11.0 [exact] .tool-versions',
    'node 22 [floating] .tool-versions',
  ])
})

test('mise.toml: a string, a list, a table with a version', () => {
  const toml = '[tools]\nbun = "1.4.2"\nnode = ["22.11.0", "20"]\npython = "3.12"\n'
  expect(brief(miseToolPins(toml, 'mise.toml'))).toEqual([
    'bun 1.4.2 [exact] mise.toml',
    'node 22.11.0 [exact] mise.toml',
  ])
  expect(brief(miseToolPins('[tools]\nbun = { version = "1.4" }\n', '.mise.toml'))).toEqual([
    'bun 1.4 [floating] .mise.toml',
  ])
  expect(miseToolPins('= [broken', 'mise.toml')).toEqual([])
})

test('workflow inputs: setup-bun and setup-node steps, quotes and comments, an expression is not judged', () => {
  const text = [
    'jobs:',
    '  a:',
    '    steps:',
    '      - uses: actions/checkout@v4',
    '      - uses: oven-sh/setup-bun@v2',
    '        with:',
    '          bun-version: 1.4.2',
    '      - name: node',
    '        uses: actions/setup-node@v4',
    '        with:',
    '          cache: npm',
    "          node-version: '22' # lts",
    '      - uses: oven-sh/setup-bun@v2',
    '        with:',
    '          bun-version: latest',
    '      - uses: actions/setup-node@v4',
    '        with:',
    ['          node-version: $', '{{ matrix.node }}'].join(''),
    '      - uses: oven-sh/setup-bun@v2',
    '      - run: bun-version: 9.9.9',
  ].join('\n')
  expect(brief(workflowPins(text, '.github/workflows/ci.yml'))).toEqual([
    'bun 1.4.2 [exact] .github/workflows/ci.yml: bun-version',
    'node 22 [floating] .github/workflows/ci.yml: node-version',
    'bun latest [floating] .github/workflows/ci.yml: bun-version',
  ])
  // the first step of the list: the dash and uses share a line, and the next step's inputs are not this step's
  expect(
    brief(
      workflowPins(
        '    steps:\n      - uses: oven-sh/setup-bun@v2\n      - uses: other/x@v1\n        with:\n          bun-version: 1.0.0\n',
        'action.yml',
      ),
    ),
  ).toEqual([])
})

test('images: oven/bun and node tags, variants kept, floating tags and untagged images named', () => {
  const pins = imagePins(
    [
      'oven/bun:1.4.4',
      'oven/bun:1-alpine',
      'oven/bun:1.4.1-slim',
      'oven/bun:latest',
      'oven/bun',
      'docker.io/library/node:22.11.0-alpine3.20',
      'node:lts-alpine',
      'node:alpine',
      'node:iron',
      ['oven/bun:$', '{V}'].join(''),
      'postgres:16',
      'oven/bun:1.4.4@sha256:abc',
    ],
    'Dockerfile',
  )
  expect(pins.map((p) => [p.runtime, p.current, p.version, p.suffix, p.floating])).toEqual([
    ['bun', '1.4.4', '1.4.4', '', false],
    ['bun', '1-alpine', '1', '-alpine', true],
    ['bun', '1.4.1-slim', '1.4.1', '-slim', false],
    ['bun', 'latest', '', '', true],
    ['bun', 'latest', '', '', true],
    ['node', '22.11.0-alpine3.20', '22.11.0', '-alpine3.20', false],
    ['node', 'lts-alpine', '', '-alpine', true],
    ['node', 'alpine', '', '-alpine', true],
    ['bun', '1.4.4', '1.4.4', '', false],
  ])
  expect(pins[0]?.at).toBe('Dockerfile: oven/bun')
})

const releases = (list: [string, boolean?][]): Release[] =>
  list.map(([version, lts]) => ({ version, ...(lts ? { lts } : {}) }))

test('latest release: Bun is the newest; Node stays on its own line while it is one of the three newest LTS lines, an older line goes to the newest LTS', () => {
  expect(latestRelease('bun', '1.4.3', releases([['1.4.5'], ['1.4.4'], ['1.10.0']]))?.version).toBe('1.10.0')
  const node = releases([
    ['25.1.0'],
    ['24.2.0', true],
    ['24.1.0', true],
    ['22.12.0', true],
    ['22.11.0', true],
    ['20.19.0', true],
    ['18.20.0', true],
  ])
  expect(latestRelease('node', '24.1.0', node)?.version).toBe('24.2.0')
  expect(latestRelease('node', '22', node)?.version).toBe('22.12.0')
  expect(latestRelease('node', '20.1.0', node)?.version).toBe('20.19.0')
  expect(latestRelease('node', '18', node)?.version).toBe('24.2.0')
  expect(latestRelease('node', '', node)?.version).toBe('24.2.0')
  expect(latestRelease('node', '22', [])).toBeUndefined()
})
