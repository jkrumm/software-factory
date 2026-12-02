import { describe, expect, test } from 'bun:test'
import { checkPage, repoPath, REPO_URL } from '../guide-links.ts'

const FILE = 'docs/guide/issues.md'

const present = ['docs/guide/leads.md', 'docs/guide/diagrams/loop.svg', 'apps/server/src/domains/work/table.ts', 'apps']
const exists = (path: string) => present.includes(path)
const check = (body: string) => checkPage(FILE, `# Issues\n\n${body}\n`, exists).map((f) => f.message)

describe('repoPath', () => {
  test('a master blob or tree names its path', () => {
    expect(repoPath(`${REPO_URL}/blob/master/scripts/x.ts`)).toEqual({ path: 'scripts/x.ts' })
    expect(repoPath(`${REPO_URL}/tree/master/apps`)).toEqual({ path: 'apps' })
  })
  test('a commit is unpinned from master, another URL is not a repo link', () => {
    expect(repoPath(`${REPO_URL}/blob/a36e5f0105b71add9c685cb4838b0baa7e46e1a8/a.ts`)).toBe('unpinned')
    expect(repoPath(`${REPO_URL}/issues`)).toBeNull()
    expect(repoPath('https://github.com/sairyss/domain-driven-hexagon')).toBeNull()
  })
})

describe('checkPage', () => {
  test('a clean page has no finding', () => {
    const body = [
      'See [Leads](./leads.md#the-brief) and ![the loop](./diagrams/loop.svg).',
      `The [table](${REPO_URL}/blob/master/apps/server/src/domains/work/table.ts), the [apps](${REPO_URL}/tree/master/apps).`,
      '> [!NOTE]',
      '> A GitHub alert.',
      '[a section](#issues), [elsewhere](https://example.com/x)',
    ].join('\n')
    expect(check(body)).toEqual([])
  })

  test('frontmatter, a missing H1, a container and a component are refused', () => {
    const findings = checkPage(FILE, '---\ntitle: X\n---\n\n::: tip\nx\n:::\n\n<Badge text="x" />\n', exists)
    const messages = findings.map((f) => f.message).join('\n')
    expect(messages).toContain('frontmatter')
    expect(messages).toContain('# H1')
    expect(messages).toContain('`:::` container')
    expect(messages).toContain('component tag')
  })

  test('a root-absolute link, a missing file and a path out of the guide are refused', () => {
    expect(check('[a](/issues)')[0]).toContain('root-absolute')
    expect(check('[a](./capacity.md)')[0]).toContain('no such file')
    expect(check('[a](../../apps/server/src/main.ts)')[0]).toContain('link into master')
  })

  test('a link into the repo points at master and holds the path', () => {
    expect(check(`[a](${REPO_URL}/blob/a36e5f0105b71add9c685cb4838b0baa7e46e1a8/README.md)`)[0]).toContain(
      'link master',
    )
    expect(check(`[a](${REPO_URL}/blob/master/gone.ts)`)[0]).toContain('does not exist')
  })

  test('a link that ends in a line anchor is refused', () => {
    const table = `${REPO_URL}/blob/master/apps/server/src/domains/work/table.ts`
    expect(check(`[a](${table}#L12)`)[0]).toContain('line anchor')
    expect(check(`[a](${table}#L3-L9)`)[0]).toContain('line anchor')
    expect(check('[a](./leads.md#L12)')[0]).toContain('line anchor')
    expect(check('[a](#L12)')[0]).toContain('line anchor')
  })

  test('a picture comes from the guide or from docs/pictures and exists', () => {
    const shows = (body: string) =>
      checkPage(FILE, `# Issues\n\n${body}\n`, (path) => path === 'docs/pictures/a.dark.svg').map((f) => f.message)
    expect(shows('<source media="(prefers-color-scheme: dark)" srcset="../pictures/a.dark.svg">')).toEqual([])
    expect(shows('<img src="../pictures/gone.light.svg" alt="x">')[0]).toContain('no such file')
    expect(shows('<img src="../../apps/a.svg" alt="x">')[0]).toContain('a picture comes from')
  })

  test('links inside fenced and inline code are not links', () => {
    expect(check('```md\n[a](/root)\n::: tip\n```\n`[b](/root)`')).toEqual([])
  })
})
