import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { aboutVerb } from '../src/about.ts'
import { HeldLines } from '../src/held.ts'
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

/** A call that asks for JSON, as `run` makes it: its held stderr lines end with the code, so a success drops those no notice carries. */
async function asJson(
  handle: Parameters<typeof aboutVerb>[1],
  argv: string[],
  fetcher: Parameters<typeof aboutVerb>[2],
) {
  const held = new HeldLines((text) => handle.err(text))
  const code = await aboutVerb(argv, { ...handle, held }, fetcher)
  held.end(code)
  return code
}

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

  test('--figures reads each number; a failure is null with its why, and a JSON answer says nothing on stderr', async () => {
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
    expect(await asJson(handle, ['list', '--figures', '--format', 'json'], fetcher)).toBe(0)
    const list = JSON.parse(result.out) as { id: string; figures: { value: number | null; text: string | null }[] }[]
    expect(list.find((e) => e.id === 'good')?.figures[0]).toMatchObject({ value: 20_000, text: '20k' })
    expect(list.find((e) => e.id === 'bad')?.figures[0]).toMatchObject({
      value: null,
      text: null,
      why: 'https://example.com/down answered 503',
    })
    expect(result.err).toBe('')
  })

  test('--figures tries a url once more when the fetch throws; the second answer is the number, with no stderr line', async () => {
    const root = join(dir, 'figure-retry')
    const figure = (label: string, url: string) =>
      [`  figures:`, `    - { label: ${label}, url: ${url}, path: data.0.count, floor: 1000 }`].join('\n')
    await repo(root, 'cold', about('Cold', [figure('users', 'https://example.com/cold')]))
    const { io: handle, result } = io(root)
    const calls: string[] = []
    const fetcher = async (url: string) => {
      calls.push(url)
      if (calls.length === 1) throw new Error('The operation timed out.')
      return { ok: true, status: 200, json: async () => ({ data: [{ count: 20_431 }] }) }
    }
    expect(await asJson(handle, ['list', '--figures', '--format', 'json'], fetcher)).toBe(0)
    const list = JSON.parse(result.out) as { id: string; figures: { value: number | null }[] }[]
    expect(list.find((e) => e.id === 'cold')?.figures[0]).toMatchObject({ value: 20_000 })
    expect(calls).toHaveLength(2)
    expect(result.err).toBe('')
  })

  test('--figures reads a body that stalls once again; the second read is the number', async () => {
    const root = join(dir, 'figure-stall')
    await repo(
      root,
      'stall',
      about('Stall', [
        '  figures:',
        '    - { label: users, url: https://example.com/stall, path: data.0.count, floor: 1000 }',
      ]),
    )
    const { io: handle, result } = io(root)
    let reads = 0
    const fetcher = async () => ({
      ok: true,
      status: 200,
      json: async () => {
        reads += 1
        if (reads === 1) throw new Error('The operation timed out.')
        return { data: [{ count: 20_431 }] }
      },
    })
    expect(await asJson(handle, ['list', '--figures', '--format', 'json'], fetcher)).toBe(0)
    const list = JSON.parse(result.out) as { id: string; figures: { value: number | null }[] }[]
    expect(list.find((e) => e.id === 'stall')?.figures[0]).toMatchObject({ value: 20_000 })
    expect(reads).toBe(2)
    expect(result.err).toBe('')
  })

  test('--figures gives null with its why, and no stderr line in a JSON answer, for a figure whose url throws twice', async () => {
    const root = join(dir, 'figure-gone')
    const figure = (label: string, url: string) =>
      [`  figures:`, `    - { label: ${label}, url: ${url}, path: data.0.count, floor: 1000 }`].join('\n')
    await repo(root, 'gone', about('Gone', [figure('users', 'https://example.com/gone')]))
    const { io: handle, result } = io(root)
    const calls: string[] = []
    const fetcher = async (url: string): Promise<never> => {
      calls.push(url)
      throw new Error('The operation timed out.')
    }
    expect(await asJson(handle, ['list', '--figures', '--format', 'json'], fetcher)).toBe(0)
    const list = JSON.parse(result.out) as { id: string; figures: { value: number | null; text: string | null }[] }[]
    expect(list.find((e) => e.id === 'gone')?.figures[0]).toMatchObject({
      value: null,
      text: null,
      why: 'The operation timed out.',
    })
    expect(calls).toHaveLength(2)
    expect(result.err).toBe('')
  })

  test('--figures in plain output still says each failed figure on stderr', async () => {
    const root = join(dir, 'figure-plain')
    const figure = (label: string, url: string) =>
      [`  figures:`, `    - { label: ${label}, url: ${url}, path: data.0.count, floor: 1000 }`].join('\n')
    await repo(root, 'plain', about('Plain', [figure('users', 'https://example.com/plain')]))
    const { io: handle, result } = io(root)
    const fetcher = async () => ({ ok: false, status: 503, json: async () => ({}) })
    expect(await aboutVerb(['list', '--figures'], handle, fetcher)).toBe(0)
    expect(result.err).toBe('about: plain: figure "users": https://example.com/plain answered 503\n')
  })

  test('--figures fills a null release from npm; a .changes/ release is not fetched, a 404 is null with its releaseWhy', async () => {
    const root = join(dir, 'release')
    const npm = (name: string) => ['  packages:', `    - { registry: npm, name: '${name}' }`]
    await repo(root, 'lib', about('Lib', npm('@scope/lib')))
    await repo(root, 'own', about('Own', npm('own')), { '.changes/2.0.0.md': 'x' })
    await repo(root, 'none', about('None', npm('none')))
    const calls: string[] = []
    const fetcher = async (url: string) => {
      calls.push(url)
      return url.includes('/none/')
        ? { ok: false, status: 404, json: async () => ({}) }
        : { ok: true, status: 200, json: async () => ({ version: '3.41.0' }) }
    }
    const releases = async (argv: string[]) => {
      const { io: handle, result } = io(root)
      expect(await asJson(handle, ['list', '--format', 'json', ...argv], fetcher)).toBe(0)
      const list = JSON.parse(result.out) as { id: string; release: string | null; releaseWhy: string | null }[]
      return {
        release: Object.fromEntries(list.map((e) => [e.id, e.release])),
        why: Object.fromEntries(list.map((e) => [e.id, e.releaseWhy])),
        err: result.err,
      }
    }
    expect((await releases([])).release).toEqual({ lib: null, own: '2.0.0', none: null })
    expect(calls).toEqual([])
    const figures = await releases(['--figures'])
    expect(figures.release).toEqual({ lib: '3.41.0', own: '2.0.0', none: null })
    expect(calls.sort()).toEqual([
      'https://registry.npmjs.org/@scope/lib/latest',
      'https://registry.npmjs.org/none/latest',
    ])
    expect(figures.why).toEqual({
      lib: null,
      own: null,
      none: 'https://registry.npmjs.org/none/latest answered 404',
    })
    expect(figures.err).toBe('')
  })

  test('--figures fetches a url shared by two figures once and both read its number', async () => {
    const root = join(dir, 'figure-shared')
    const figure = (label: string, url: string) =>
      [`    - { label: ${label}, url: ${url}, path: data.0.count, floor: 1000 }`].join('\n')
    await repo(
      root,
      'shared',
      about('Shared', [
        '  figures:',
        figure('users', 'https://example.com/shared'),
        figure('votes', 'https://example.com/shared'),
      ]),
    )
    const { io: handle, result } = io(root)
    const calls: string[] = []
    const fetcher = async (url: string) => {
      calls.push(url)
      return { ok: true, status: 200, json: async () => ({ data: [{ count: 20_431 }] }) }
    }
    expect(await asJson(handle, ['list', '--figures', '--format', 'json'], fetcher)).toBe(0)
    const list = JSON.parse(result.out) as { id: string; figures: { value: number | null }[] }[]
    const shared = list.find((e) => e.id === 'shared')
    expect(shared?.figures.map((f) => f.value)).toEqual([20_000, 20_000])
    expect(calls).toHaveLength(1)
  })
})

describe('factory about render', () => {
  const cwdIo = (cwd: string, roots = dir) => {
    const handle = io(roots)
    return { ...handle, io: { ...handle.io, cwd: () => cwd } }
  }
  const renderIn = async (cwd: string, argv: string[] = []) => {
    const { io: handle, result } = cwdIo(cwd)
    const code = await run(['about', 'render', ...argv], handle)
    return { code, ...result }
  }

  test('a scratch checkout: render exits 1 and names each difference, --write 0, then render 0; a fixture package.json stays', async () => {
    const root = join(dir, 'render')
    const packageJson = (name: string) => `{\n  "name": "${name}",\n  "version": "1.0.0"\n}\n`
    await repo(
      root,
      'tool',
      about('Tool', ['  packages:', '    - { registry: npm, name: tool }', '  site: https://tool.example.com']),
      {
        'README.md': '# Old tool\n\nText.\n',
        'packages/tool/package.json': packageJson('tool'),
        'test/fixtures/pkg/package.json': packageJson('tool'),
        '.github/workflows/ci.yml': 'name: ci\n',
        '.git/config': GIT('git@github.com:owner/tool.git'),
      },
    )
    const checkout = join(root, 'tool')
    const first = await renderIn(checkout)
    expect(first.code).toBe(1)
    expect(first.out).toContain('README.md: no <!-- about:start -->')
    expect(first.out).toContain('packages/tool/package.json: description is missing')
    expect(await Bun.file(join(checkout, 'README.md')).text()).toBe('# Old tool\n\nText.\n')

    const written = await renderIn(checkout, ['--write'])
    expect(written.code).toBe(0)
    expect(written.out).toBe('')
    expect(written.err).toContain('about: wrote README.md')
    const readme = await Bun.file(join(checkout, 'README.md')).text()
    expect(readme.startsWith('<!-- about:start -->\n# Tool\n\nA line that ends here.\n')).toBe(true)
    expect(readme.endsWith('<!-- about:end -->\n\n# Old tool\n\nText.\n')).toBe(true)
    const pkg = JSON.parse(await Bun.file(join(checkout, 'packages/tool/package.json')).text())
    expect(pkg).toMatchObject({
      description: 'A line that ends here.',
      homepage: 'https://tool.example.com',
      keywords: ['thing'],
    })
    expect(await Bun.file(join(checkout, 'test/fixtures/pkg/package.json')).text()).toBe(packageJson('tool'))

    const again = await renderIn(checkout)
    expect(again).toMatchObject({ code: 0, out: '' })
  })

  test('the siblings of uses come from the repo roots; a worktree reads the remote of its repo', async () => {
    const root = join(dir, 'worktree')
    await repo(root, 'lib', about('Lib').replace('group: product', 'group: stack'), {
      '.git/config': GIT('git@github.com:owner/lib.git'),
    })
    await repo(root, 'app', about('App').replace('uses: []', 'uses: [lib]'), {
      '.git': `gitdir: ${join(root, 'app', 'app-git', 'worktrees', 'w')}\n`,
      'app-git/worktrees/w/commondir': '../..\n',
      'app-git/config': GIT('https://github.com/owner/app.git'),
    })
    const listed = await cli(root, ['about', 'list', '--format', 'json'])
    expect(JSON.parse(listed.out).find((e: { id: string }) => e.id === 'app').repo).toBe('https://github.com/owner/app')
    const { io: handle } = cwdIo(join(root, 'app'), root)
    const code = await run(['about', 'render', '--write', '--format', 'json'], handle)
    expect(code).toBe(0)
    const readme = await Bun.file(join(root, 'app', 'README.md')).text()
    expect(readme).toContain('[GitHub](https://github.com/owner/app)')
    expect(readme).toContain('Built with [Lib](https://github.com/owner/lib).')
  })

  test('an unreadable checkout exits 2, and so does a lone marker', async () => {
    const root = join(dir, 'broken')
    await repo(root, 'plain', '# no record', {})
    const none = await renderIn(join(root, 'plain'))
    expect(none.code).toBe(2)
    expect(none.err).toContain('no about record')
    await repo(root, 'lone', about('Lone'), { 'README.md': '<!-- about:start -->\nx\n' })
    expect((await renderIn(join(root, 'lone'))).code).toBe(2)
    expect((await renderIn(join(root, 'missing'))).code).toBe(2)
  })
})

describe('factory about schema', () => {
  test('prints the JSON Schema of the list', async () => {
    const { code, out } = await cli(dir, ['about', 'schema'])
    expect(code).toBe(0)
    expect(Object.keys(JSON.parse(out).items.properties)).toHaveLength(19)
  })
})
