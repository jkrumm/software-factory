import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { aboutVerb } from '../src/about.ts'
import { run } from '../src/run.ts'

let dir: string

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-cli-about-')
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

const about = (title: string, extra: string[] = []) =>
  [
    'about:',
    `  title: '${title}'`,
    "  line: 'A line that ends here.'",
    "  text: 'A text that ends here.'",
    '  state: live',
    '  group: product',
    '  topics: [thing]',
    '  uses: []',
    '  facts:',
    "    - 'One.'",
    "    - 'Two.'",
    "    - 'Three.'",
    '  show: true',
    ...extra,
  ].join('\n')

async function repo(root: string, name: string, extra: string, files: Record<string, string> = {}): Promise<void> {
  const path = join(root, name)
  await mkdir(path, { recursive: true })
  await writeFile(join(path, 'project.yaml'), `apiVersion: factory/v2\nname: ${name}\n${extra}\n`)
  for (const [file, text] of Object.entries(files)) {
    await mkdir(join(path, file, '..'), { recursive: true })
    await writeFile(join(path, file), text)
  }
}

const GIT = (url: string) => `[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`

function io(root: string) {
  const result = { out: '', err: '' }
  return {
    result,
    io: {
      env: { FACTORY_REPO_ROOTS: root },
      out: (text: string) => {
        result.out += text
      },
      err: (text: string) => {
        result.err += text
      },
      stdin: () => Promise.resolve(''),
      readFile: (path: string) => Bun.file(path).text(),
    },
  }
}

async function cli(root: string, argv: string[]) {
  const { io: handle, result } = io(root)
  const code = await run(argv, handle)
  return { code, ...result }
}

describe('factory about list', () => {
  test('lists shown projects with repo, licence, release and usedBy; a work or silent project is left out', async () => {
    const root = join(dir, 'list')
    await repo(root, 'lib', about('Lib').replace('group: product', 'group: stack'), {
      LICENSE: 'MIT License\n\nCopyright',
      '.changes/1.9.0.md': 'x',
      '.changes/1.10.0.md': 'x',
      '.git/config': GIT('git@github.com:owner/lib.git'),
    })
    await repo(root, 'app', about('App').replace('uses: []', 'uses: [lib]'), {
      '.git/config': GIT('https://github.com/owner/app.git'),
    })
    await repo(root, 'job', 'work: true')
    await repo(root, 'silent', 'ship: push')
    const { code, out } = await cli(root, ['about', 'list', '--format', 'json'])
    expect(code).toBe(0)
    const list = JSON.parse(out) as {
      id: string
      repo: string | null
      licence: string | null
      release: string | null
      usedBy: string[]
    }[]
    expect(list.map((e) => e.id)).toEqual(['app', 'lib'])
    expect(list[1]).toMatchObject({
      repo: 'https://github.com/owner/lib',
      licence: 'MIT',
      release: '1.10.0',
      usedBy: ['app'],
    })
    expect(list[0]).toMatchObject({ licence: null, release: null, usedBy: [] })
  })

  test('plain is one tab-separated line an entry', async () => {
    const root = join(dir, 'plain')
    await repo(root, 'app', about('App'))
    const { out } = await cli(root, ['about', 'list'])
    expect(out.trim().split('\t')).toEqual(['app', 'product', 'live', 'App', '-', '-', '-', '-', '-'])
  })

  test('an unknown use exits 2 naming project and key', async () => {
    const root = join(dir, 'unknown')
    await repo(root, 'app', about('App').replace('uses: []', 'uses: [ghost]'))
    const { code, err } = await cli(root, ['about', 'list'])
    expect(code).toBe(2)
    expect(err).toContain('app: about.uses[0] \\"ghost\\" is no shown project')
  })

  test('a record that does not parse exits 2', async () => {
    const root = join(dir, 'broken')
    await repo(root, 'app', about('App').replace("'A line that ends here.'", "'no stop'"))
    expect((await cli(root, ['about', 'list'])).code).toBe(2)
  })

  test('a project.yaml that is no YAML but has an about key exits 2; one without is skipped', async () => {
    const root = join(dir, 'nonyaml')
    await repo(root, 'app', about('App'))
    await repo(root, 'bad', 'about:\n  title: [unclosed\n')
    await repo(root, 'other', 'note: [unclosed\n')
    const { code, err } = await cli(root, ['about', 'list'])
    expect(code).toBe(2)
    expect(err).toContain('bad: project.yaml does not parse')
    expect(err).not.toContain('other')
  })

  test('plain over 8 KB is cut with a line saying so, --all prints it in full', async () => {
    const root = join(dir, 'long')
    for (let i = 0; i < 200; i++)
      await repo(
        root,
        `app-${String(i).padStart(3, '0')}`,
        about(`App ${String(i).padStart(2, '0')} with a long title`),
      )
    const cut = (await cli(root, ['about', 'list'])).out
    const full = (await cli(root, ['about', 'list', '--all'])).out
    expect(cut).toContain('--all prints it in full')
    expect(full).not.toContain('--all prints it in full')
    expect(full.trim().split('\n')).toHaveLength(200)
  })

  test('--figures reads each number; a failure is null and a line on stderr', async () => {
    const root = join(dir, 'figures')
    const figure = (label: string, url: string) =>
      [`  figures:`, `    - { label: ${label}, url: ${url}, path: data.0.count, floor: 1000 }`].join('\n')
    await repo(root, 'good', about('Good', [figure('users', 'https://example.com/ok')]))
    await repo(root, 'bad', about('Bad', [figure('users', 'https://example.com/down')]))
    const { io: handle, result } = io(root)
    const fetcher = async (url: string) =>
      url.endsWith('/ok')
        ? { ok: true, status: 200, json: async () => ({ data: [{ count: 20_431 }] }) }
        : { ok: false, status: 503, json: async () => ({}) }
    expect(await aboutVerb(['list', '--figures', '--format', 'json'], handle, fetcher)).toBe(0)
    const list = JSON.parse(result.out) as { id: string; figures: { value: number | null; text: string | null }[] }[]
    expect(list.find((e) => e.id === 'good')?.figures[0]).toMatchObject({ value: 20_000, text: '20k' })
    expect(list.find((e) => e.id === 'bad')?.figures[0]).toMatchObject({ value: null, text: null })
    expect(result.err).toContain('about: bad: figure "users"')
  })
})

describe('factory about schema', () => {
  test('prints the JSON Schema of the list', async () => {
    const { code, out } = await cli(dir, ['about', 'schema'])
    expect(code).toBe(0)
    expect(Object.keys(JSON.parse(out).items.properties)).toHaveLength(18)
  })
})
