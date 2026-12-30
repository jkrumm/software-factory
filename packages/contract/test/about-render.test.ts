import { describe, expect, test } from 'bun:test'
import { type AboutEntry, type AboutRenderInput, aboutRender } from '../src/index.ts'

const ROLLHOOK = {
  title: 'RollHook',
  line: 'Rolling zero-downtime Docker Compose deployments.',
  text: 'A small service on your own server. The new container must pass its health check before the old one stops.',
  state: 'live',
  group: 'product',
  site: 'https://rollhook.com',
  packages: [{ registry: 'ghcr', name: 'ghcr.io/owner/rollhook' }],
  topics: ['docker-compose', 'deployment'],
  uses: ['basalt-ui'],
  facts: ['One.', 'Two.', 'Three.'],
  show: true,
}

const sibling = (id: string, over: Partial<AboutEntry> = {}): AboutEntry => ({
  id,
  title: 'Basalt UI',
  line: 'A line.',
  text: 'A text.',
  state: 'live',
  group: 'stack',
  parent: null,
  site: null,
  docs: null,
  packages: [],
  topics: [],
  uses: [],
  usedBy: [],
  facts: [],
  figures: [],
  repo: `https://github.com/owner/${id}`,
  licence: null,
  release: null,
  releaseWhy: null,
  ...over,
})

const input = (about: Record<string, unknown>, over: Partial<AboutRenderInput> = {}): AboutRenderInput => ({
  checkout: {
    dir: 'rollhook',
    document: { apiVersion: 'factory/v2', name: 'rollhook', about },
    remote: 'git@github.com:owner/rollhook.git',
    licenceText: 'GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007',
    changes: [],
  },
  workflows: ['ci.yml', 'security.yml'],
  siblings: [sibling('basalt-ui', { site: 'https://basalt.example.com' })],
  readme: undefined,
  packageFiles: [],
  ...over,
})

function ok(result: ReturnType<typeof aboutRender>) {
  if (!result.ok) throw new Error(result.problems.join('; '))
  return result
}

const readmeOf = (result: ReturnType<typeof aboutRender>) =>
  ok(result).files.find((f) => f.path === 'README.md')?.text ?? ''

describe('aboutRender: the README block', () => {
  test('RollHook: the heading and its line come first, then badges, links and Built with', () => {
    const text = readmeOf(aboutRender(input(ROLLHOOK)))
    expect(text.split('\n').slice(0, 5)).toEqual([
      '<!-- about:start -->',
      '# RollHook',
      '',
      'Rolling zero-downtime Docker Compose deployments.',
      '',
    ])
    const badges = text.split('\n')[5] ?? ''
    expect(badges.indexOf('workflows/ci.yml/badge.svg')).toBeGreaterThan(-1)
    expect(badges.indexOf('workflows/security.yml/badge.svg')).toBeGreaterThan(badges.indexOf('ci.yml'))
    expect(badges.indexOf('github/v/release/owner/rollhook')).toBeGreaterThan(badges.indexOf('security.yml'))
    expect(badges.indexOf('github/license/owner/rollhook')).toBeGreaterThan(badges.indexOf('release'))
    expect(text).toContain('[Website](https://rollhook.com) · [GitHub](https://github.com/owner/rollhook)')
    expect(text).toContain('Built with [Basalt UI](https://basalt.example.com).')
    expect(text.endsWith('<!-- about:end -->\n')).toBe(true)
  })

  test('a badge only when its file or package applies; npm and brew forms; the CI file the record names', () => {
    const about = {
      ...ROLLHOOK,
      uses: [],
      packages: [
        { registry: 'npm', name: '@owner/thing' },
        { registry: 'brew', name: 'owner/tap/thing' },
      ],
    }
    const text = readmeOf(
      aboutRender(
        input(about, {
          workflows: ['build.yml'],
          checkout: {
            dir: 'rollhook',
            document: { apiVersion: 'factory/v2', name: 'rollhook', ciWorkflow: 'build.yml', about },
            remote: 'https://github.com/owner/rollhook.git',
            licenceText: undefined,
            changes: [],
          },
          packageFiles: [{ path: 'package.json', text: '{"name":"@owner/thing","version":"1.0.0"}' }],
        }),
      ),
    )
    expect(text).toContain('workflows/build.yml/badge.svg')
    expect(text).not.toContain('security.yml')
    expect(text).toContain('img.shields.io/npm/v/@owner/thing')
    expect(text.split('img.shields.io/github/v/release/owner/rollhook')).toHaveLength(2)
    expect(text).not.toContain('img.shields.io/homebrew')
    expect(text).not.toContain('github/license')
    expect(text).not.toContain('Built with')
  })

  test('a brew name without a slash is a formula of Homebrew itself', () => {
    const text = readmeOf(aboutRender(input({ ...ROLLHOOK, packages: [{ registry: 'brew', name: 'thing' }] })))
    expect(text).toContain('img.shields.io/homebrew/v/thing')
    expect(text).not.toContain('github/v/release')
  })

  test('a tap and an image of one record draw the release badge once', () => {
    const packages = [{ registry: 'brew', name: 'owner/tap/thing' }, ...ROLLHOOK.packages]
    const text = readmeOf(aboutRender(input({ ...ROLLHOOK, packages })))
    expect(text.split('img.shields.io/github/v/release/')).toHaveLength(2)
  })

  test('a private record has no badge and no link to its repo', () => {
    const text = readmeOf(aboutRender(input({ ...ROLLHOOK, private: true })))
    expect(text).not.toContain('shields.io')
    expect(text).not.toContain('badge.svg')
    expect(text).not.toContain('github.com')
    expect(text).toContain('[Website](https://rollhook.com)')
  })

  test('a sibling links to its site, else its repo of the same owner, else stays bare', () => {
    const siblings = [
      sibling('a', { title: 'A', site: 'https://a.example.com' }),
      sibling('b', { title: 'B' }),
      sibling('c', { title: 'C', repo: 'https://github.com/other/c' }),
    ]
    const text = readmeOf(aboutRender(input({ ...ROLLHOOK, uses: ['a', 'b', 'c'] }, { siblings })))
    expect(text).toContain('Built with [A](https://a.example.com), [B](https://github.com/owner/b) and C.')
  })

  test('a use that is no shown project is a problem', () => {
    expect(aboutRender(input({ ...ROLLHOOK, uses: ['nothing'] }, { siblings: [] }))).toEqual({
      ok: false,
      problems: ['about.uses "nothing" is no shown project'],
    })
  })

  test('markers: no README, no markers, equal, differing and a lone marker', () => {
    const first = ok(aboutRender(input(ROLLHOOK)))
    expect(first.differences.map((d) => d.file)).toEqual(['README.md'])
    const block = readmeOf(aboutRender(input(ROLLHOOK))).trimEnd()
    const top = ok(aboutRender(input(ROLLHOOK, { readme: '# Old\n\nText.\n' })))
    expect(top.files[0]?.text).toBe(`${block}\n\n# Old\n\nText.\n`)
    const equal = ok(aboutRender(input(ROLLHOOK, { readme: `${block}\n\nRest.\n` })))
    expect(equal.differences).toEqual([])
    expect(equal.files).toEqual([])
    const stale = ok(
      aboutRender(input(ROLLHOOK, { readme: '<!-- about:start -->\nold\n<!-- about:end -->\n\nRest.\n' })),
    )
    expect(stale.files[0]?.text).toBe(`${block}\n\nRest.\n`)
    expect(stale.differences[0]?.message).toContain('differs')
    expect(aboutRender(input(ROLLHOOK, { readme: '<!-- about:start -->\nold\n' })).ok).toBe(false)
  })

  test('a checkout with no record, or an unparsed one, is a problem', () => {
    const bare = input(ROLLHOOK)
    expect(
      aboutRender({ ...bare, checkout: { ...bare.checkout, document: { apiVersion: 'factory/v2', name: 'rollhook' } } })
        .ok,
    ).toBe(false)
    expect(aboutRender({ ...bare, checkout: { ...bare.checkout, unparsed: 'bad' } })).toEqual({
      ok: false,
      problems: ['project.yaml does not parse: bad'],
    })
  })
})

describe('aboutRender: package files', () => {
  const about = { ...ROLLHOOK, uses: [], packages: [{ registry: 'npm', name: 'rollhook' }] }
  const readme = readmeOf(
    aboutRender(input(about, { packageFiles: [{ path: 'package.json', text: '{"name":"rollhook"}' }] })),
  ).trimEnd()
  const withPackages = (packageFiles: { path: string; text: string }[]) =>
    aboutRender(input(about, { readme, packageFiles }))

  test('description, homepage and keywords are set in place; a missing key goes after version', () => {
    const result = ok(
      withPackages([
        {
          path: 'packages/x/package.json',
          text: '{\n\t"name": "rollhook",\n\t"version": "1.2.3",\n\t"description": "old",\n\t"main": "i.js"\n}\n',
        },
      ]),
    )
    expect(result.differences.map((d) => d.message)).toEqual([
      'description is "old", it should be "Rolling zero-downtime Docker Compose deployments."',
      'homepage is missing, it should be "https://rollhook.com"',
      'keywords is missing, it should be ["deployment","docker-compose"]',
    ])
    const file = result.files[0]
    expect(file?.path).toBe('packages/x/package.json')
    expect(Object.keys(JSON.parse(file?.text ?? '{}'))).toEqual([
      'name',
      'version',
      'homepage',
      'keywords',
      'description',
      'main',
    ])
    expect(file?.text.startsWith('{\n\t"name"')).toBe(true)
    expect(file?.text.endsWith('}\n')).toBe(true)
  })

  test('keywords are written sorted and compared as a set', () => {
    const unsorted = '{"name":"rollhook","keywords":["docker-compose","deployment"]}'
    const written = ok(withPackages([{ path: 'package.json', text: unsorted }])).files[0]?.text ?? ''
    expect(JSON.parse(written).keywords).toEqual(['deployment', 'docker-compose'])
    const reordered = written.replace(/"deployment",(\s*)"docker-compose"/, '"docker-compose",$1"deployment"')
    expect(reordered).not.toBe(written)
    for (const text of [written, reordered]) {
      expect(ok(withPackages([{ path: 'package.json', text }])).differences).toEqual([])
    }
  })

  test('the file with the fewest path segments, so a fixture copy stays untouched', () => {
    const text = '{"name":"rollhook","version":"1.0.0"}'
    const result = ok(
      withPackages([
        { path: 'test/fixtures/pkg/package.json', text },
        { path: 'packages/rollhook/package.json', text },
      ]),
    )
    expect(result.files.map((f) => f.path)).toEqual(['packages/rollhook/package.json'])
  })

  test('a tie of depth, or no file of the name, is a problem; an equal file differs in nothing', () => {
    const text = '{"name":"rollhook"}'
    expect(
      withPackages([
        { path: 'a/package.json', text },
        { path: 'b/package.json', text },
      ]).ok,
    ).toBe(false)
    expect(withPackages([]).ok).toBe(false)
    const done = ok(withPackages([{ path: 'package.json', text }]))
    const again = ok(withPackages([{ path: 'package.json', text: done.files[0]?.text ?? '' }]))
    expect(again.differences).toEqual([])
  })
})
