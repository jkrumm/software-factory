import { describe, expect, test } from 'bun:test'
import {
  type AboutCheckout,
  AboutList,
  aboutJsonSchema,
  aboutList,
  figureText,
  figureValue,
  githubRepoOf,
  licenceOf,
  newestRelease,
} from '../src/index.ts'

const record = (over: Record<string, unknown> = {}) => ({
  title: 'Thing',
  line: 'A thing that does one job.',
  text: 'A longer text about the thing.',
  state: 'live',
  group: 'product',
  topics: ['thing'],
  uses: [],
  facts: ['One.', 'Two.', 'Three.'],
  show: true,
  ...over,
})

const checkout = (
  dir: string,
  about: Record<string, unknown> | undefined,
  over: Partial<AboutCheckout> & { top?: Record<string, unknown> } = {},
): AboutCheckout => {
  const { top = {}, ...rest } = over
  return {
    dir,
    document: { apiVersion: 'factory/v2', name: dir, ...(about ? { about } : {}), ...top },
    remote: `git@github.com:owner/${dir}.git`,
    licenceText: undefined,
    changes: [],
    ...rest,
  }
}

const entries = (checkouts: AboutCheckout[]) => {
  const result = aboutList(checkouts)
  if (!result.ok) throw new Error(result.problems.join('; '))
  return result.entries
}

describe('aboutList', () => {
  test('a product comes before a stack, then by title', () => {
    const ids = entries([
      checkout('zeta', record({ title: 'Zeta', group: 'stack' })),
      checkout('beta', record({ title: 'beta' })),
      checkout('alpha', record({ title: 'Alpha', group: 'stack' })),
      checkout('omega', record({ title: 'Omega' })),
    ]).map((entry) => entry.id)
    expect(ids).toEqual(['beta', 'omega', 'alpha', 'zeta'])
  })

  test('usedBy names the shown projects whose uses name it, in list order', () => {
    const list = entries([
      checkout('lib', record({ title: 'Lib', group: 'stack' })),
      checkout('b-app', record({ title: 'B', uses: ['lib'] })),
      checkout('a-app', record({ title: 'A', uses: ['lib'] })),
    ])
    expect(list.map((e) => [e.id, e.usedBy])).toEqual([
      ['a-app', []],
      ['b-app', []],
      ['lib', ['a-app', 'b-app']],
    ])
  })

  test('an unknown or unshown uses or parent is named with its project and key', () => {
    const unknown = aboutList([checkout('app', record({ uses: ['ghost'] }))])
    expect(unknown).toEqual({ ok: false, problems: ['app: about.uses[0] "ghost" is no shown project'] })
    const hidden = aboutList([
      checkout('app', record({ parent: 'lib' })),
      checkout('lib', record({ group: 'stack', show: false })),
    ])
    expect(hidden).toEqual({ ok: false, problems: ['app: about.parent "lib" is no shown project'] })
  })

  test('private: true gives repo null, a public one its address', () => {
    const [open, closed] = entries([
      checkout('open', record({ title: 'A' })),
      checkout('closed', record({ title: 'B', private: true })),
    ])
    expect(open?.repo).toBe('https://github.com/owner/open')
    expect(closed?.repo).toBeNull()
  })

  test('a work project is never listed, even with a record', () => {
    expect(
      entries([checkout('job', record(), { top: { work: true } }), checkout('app', record())]).map((e) => e.id),
    ).toEqual(['app'])
  })

  test('a project without an about key or with show false is skipped; a broken record is a problem', () => {
    expect(entries([checkout('plain', undefined), checkout('quiet', record({ show: false }))])).toEqual([])
    const broken = aboutList([checkout('bad', record({ line: 'no full stop' }))])
    expect(broken.ok).toBe(false)
    expect(aboutList([{ ...checkout('junk', undefined), document: undefined }])).toEqual({ ok: true, entries: [] })
  })

  test('the entry carries the licence and the newest release', () => {
    const [entry] = entries([
      checkout('app', record(), {
        licenceText: 'MIT License\n\nCopyright',
        changes: ['1.9.0.md', '1.10.0.md', 'unreleased'],
      }),
    ])
    expect(entry).toMatchObject({ licence: 'MIT', release: '1.10.0' })
    expect(AboutList.parse([entry])).toHaveLength(1)
  })
})

describe('newestRelease', () => {
  test('1.10.0 is newer than 1.9.0, a release than its pre-release', () => {
    expect(newestRelease(['1.9.0.md', '1.10.0.md'])).toBe('1.10.0')
    expect(newestRelease(['v2.0.0-rc.1.md', 'v2.0.0.md', '1.9.9.md'])).toBe('2.0.0')
    expect(newestRelease(['2.0.0-rc.2.md', '2.0.0-rc.10.md'])).toBe('2.0.0-rc.10')
  })
  test('a file that is no version is not one', () => {
    expect(newestRelease(['README.md', 'unreleased', '1.0.md'])).toBeNull()
  })
})

describe('githubRepoOf and licenceOf', () => {
  test('https and ssh remotes of github.com give the address', () => {
    expect(githubRepoOf('git@github.com:jkrumm/x.git')).toBe('https://github.com/jkrumm/x')
    expect(githubRepoOf('https://token@github.com/jkrumm/x')).toBe('https://github.com/jkrumm/x')
    expect(githubRepoOf('https://example.com/a/b.git')).toBeNull()
  })
  test('the AGPL is told from the GPL', () => {
    expect(licenceOf('GNU AFFERO GENERAL PUBLIC LICENSE\nVersion 3, 19 November 2007')).toBe('AGPL-3.0')
    expect(licenceOf('GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007')).toBe('GPL-3.0')
    expect(licenceOf('Something else')).toBeNull()
  })
})

describe('figures', () => {
  test('the number at a dot path rounds down to the floor', () => {
    expect(figureValue({ data: [{ count: 20_431 }] }, 'data.0.count', 1000)).toBe(20_000)
    expect(figureValue({ n: 'x' }, 'n', 1)).toBeNull()
    expect(figureValue({ n: 1 }, 'm.k', 1)).toBeNull()
  })
  test('20k for a multiple of 1000, else the digits', () => {
    expect(figureText(20_000)).toBe('20k')
    expect(figureText(1500)).toBe('1500')
    expect(figureText(0)).toBe('0')
  })
})

describe('aboutJsonSchema', () => {
  test('the item has 18 properties', () => {
    const items = (aboutJsonSchema() as { items: { properties: object } }).items
    expect(Object.keys(items.properties)).toHaveLength(18)
  })
})
