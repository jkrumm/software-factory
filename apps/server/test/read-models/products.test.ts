import { afterAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { readProjectGroups } from '../../src/read/project-groups.ts'
import { type ProductProject, productOfAbout, productsOf } from '../../src/read/products.ts'
import { readProductsFile } from '../../src/read/roadmap.ts'

/** The groups fixture of projects.test.ts: a Tooling group by name, a Work group by path. */
const groupsFile = join(mkdtempSync(join(tmpdir(), 'products-groups-')), 'groups.json')
writeFileSync(
  groupsFile,
  JSON.stringify({
    fallback: 'OTHER',
    groups: [
      { label: 'TOOLING', members: ['basalt-ui', 'basalt-server', 'basalt-config'] },
      { label: 'WORK', paths: ['work-app'] },
    ],
  }),
)
const groups = await readProjectGroups(groupsFile)
afterAll(() => rmSync(dirname(groupsFile), { recursive: true, force: true }))

const projects: ProductProject[] = [
  { name: 'basalt-ui', repo: '/src/basalt-ui', work: false },
  { name: 'basalt-server', repo: '/src/basalt-server', work: false },
  { name: 'basalt-config', repo: '/src/basalt-config', work: false },
  { name: 'open-app', repo: '/src/open-app', work: false },
  { name: 'work-app', repo: '/src/work-app', work: true },
]
const BASALT_REPOS = ['basalt-ui', 'basalt-server', 'basalt-config']
const file = { products: [{ name: 'basalt', repos: BASALT_REPOS }] }

test('the three basalt repos are one product in group Tooling', () => {
  const products = productsOf(file, groups, projects)
  for (const repo of BASALT_REPOS) expect(products.productOf(repo)).toBe('basalt')
  expect(products.reposOf('basalt')).toEqual(BASALT_REPOS)
  expect(products.groupOf('basalt')).toBe('Tooling')
  expect(products.warning).toBeNull()
})

test('a repo no product lists is its own product', () => {
  const products = productsOf(file, groups, projects)
  expect(products.productOf('open-app')).toBe('open-app')
  expect(products.reposOf('open-app')).toEqual(['open-app'])
  expect(products.groupOf('open-app')).toBe('Other')
})

test('a work repo is flagged, an open one is not', () => {
  const products = productsOf(file, groups, projects)
  expect(products.isWork('work-app')).toBe(true)
  expect(products.isWork('basalt-ui')).toBe(false)
})

test('a product named twice keeps the repos of both entries', () => {
  const twice = {
    products: [
      { name: 'basalt', repos: ['basalt-ui'] },
      { name: 'basalt', repos: ['basalt-server'] },
    ],
  }
  const products = productsOf(twice, groups, projects)
  expect(products.reposOf('basalt')).toEqual(['basalt-ui', 'basalt-server'])
  expect(products.productOf('basalt-server')).toBe('basalt')
})

test('a repo the file names that is no project is ignored with one warning', () => {
  const withGhost = { products: [{ name: 'basalt', repos: ['basalt-ui', 'ghost-repo', 'basalt-server'] }] }
  const products = productsOf(withGhost, groups, projects)
  expect(products.reposOf('basalt')).toEqual(['basalt-ui', 'basalt-server'])
  expect(products.productOf('ghost-repo')).toBe('ghost-repo')
  expect(products.warning).toContain('ghost-repo')
})

test('a renamed product keeps its key, takes the old entry that still has the old name, and answers to it', () => {
  const renamed = {
    products: [
      { key: 'poker', name: 'open-app', formerNames: ['Card Table'], repos: ['open-app'] },
      // the private overlay, one entry by the key and one still under the old name
      { key: 'poker', name: 'Cards', repos: ['basalt-ui'] },
      { name: 'Card Table', repos: ['basalt-server'] },
    ],
  }
  const products = productsOf(renamed, groups, projects)
  expect(products.names).toEqual(['open-app'])
  expect(products.reposOf('open-app')).toEqual(['open-app', 'basalt-ui', 'basalt-server'])
  // the chats and pins of the product are stored under its key
  expect(products.keyOf('open-app')).toBe('poker')
  for (const typed of ['poker', 'open-app', 'CARD TABLE', 'Cards']) expect(products.named(typed)).toBe('open-app')
})

test('a plan belongs to the product of the first project it builds, else of its own', () => {
  const products = productsOf(file, groups, projects)
  expect(productOfAbout(products, { about: ['basalt-server', 'open-app'], project: 'open-app' })).toBe('basalt')
  expect(productOfAbout(products, { about: [], project: 'open-app' })).toBe('open-app')
})

test('the overlay adds its products after the tracked file, and a missing or broken one is ignored', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'products-overlay-'))
  const tracked = join(dir, 'tracked.json')
  const overlay = join(dir, 'overlay.json')
  await Bun.write(tracked, JSON.stringify({ products: [{ name: 'basalt', repos: ['basalt-ui'] }] }))
  expect(await readProductsFile(tracked, join(dir, 'absent.json'))).toEqual({
    products: [{ name: 'basalt', repos: ['basalt-ui'] }],
  })
  await Bun.write(overlay, '{ not json')
  expect(await readProductsFile(tracked, overlay)).toEqual({ products: [{ name: 'basalt', repos: ['basalt-ui'] }] })
  await Bun.write(
    overlay,
    JSON.stringify({
      products: [
        { name: 'basalt', repos: 'basalt-ui' },
        { name: 'basalt', repos: ['basalt-server'] },
        { name: 'iris', repos: ['iris'] },
      ],
    }),
  )
  const merged = await readProductsFile(tracked, overlay)
  expect(merged).toEqual({
    products: [
      { name: 'basalt', repos: ['basalt-ui'] },
      { name: 'basalt', repos: ['basalt-server'] },
      { name: 'iris', repos: ['iris'] },
    ],
  })
  const products = productsOf(merged, groups, [...projects, { name: 'iris', repo: '/src/iris', work: false }])
  expect(products.reposOf('basalt')).toEqual(['basalt-ui', 'basalt-server'])
  expect(products.productOf('iris')).toBe('iris')
  await rm(dir, { recursive: true })
})
