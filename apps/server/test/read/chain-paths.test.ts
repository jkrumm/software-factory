import { expect, test } from 'bun:test'
import { namedPaths } from '@software-factory/contract'
import { overlapsOf } from '../../src/read/chain-paths.ts'

test('namedPaths: files with a directory, without the punctuation, line or ./ around them', () => {
  const text = [
    'src/a.ts, apps/server/src/read/chain.ts. (docs/plan.md "Checking a plan") `./scripts/x.sh`;',
    'docs/architecture.md:12-20 and src/b.ts#L3: [apps/console/src/routes/issues.$id.tsx] .github/workflows/ci.yml',
  ].join('\n')
  expect(namedPaths(text)).toEqual([
    'src/a.ts',
    'apps/server/src/read/chain.ts',
    'docs/plan.md',
    'scripts/x.sh',
    'docs/architecture.md',
    'src/b.ts',
    'apps/console/src/routes/issues.$id.tsx',
    '.github/workflows/ci.yml',
  ])
})

test('namedPaths: no URL, absolute path, glob, directory, bare name or branch; every fact of an object, once, at most 40', () => {
  expect(
    namedPaths(
      'https://example.com/a/b.html github.com/o/r.git /etc/hosts.conf ~/x/y.ts src/*.ts apps/server/ chain.ts origin/master 1.2/3.4 ../up/a.ts and/or',
    ),
  ).toEqual([])
  expect(namedPaths({ what: 'src/a.ts', more: ['src/b.ts', { deep: 'src/a.ts' }], n: 3 })).toEqual([
    'src/a.ts',
    'src/b.ts',
  ])
  expect(namedPaths(Array.from({ length: 60 }, (_, i) => `src/${i}.ts`).join(' '))).toHaveLength(40)
})

test('overlapsOf: per repo, the most shared first; a path in more than 5 % of the open nodes is hot, never a pair', () => {
  const nodes = Array.from({ length: 60 }, (_, i) => ({
    id: `issue_${i}`,
    repo: 'app',
    paths: [
      ...(i < 4 ? ['docs/architecture.md'] : []),
      ...(i < 2 ? ['src/a.ts'] : []),
      ...(i < 3 ? ['src/b.ts'] : []),
      ...(i === 5 ? ['src/alone.ts'] : []),
    ],
  }))
  const { overlaps, hot } = overlapsOf([...nodes, { id: 'issue_99', repo: 'lib', paths: ['src/a.ts'] }])
  // 3 of 60 is 5 %, not more
  expect(overlaps.map((o) => [o.repo, o.path, o.nodes.length])).toEqual([
    ['app', 'src/b.ts', 3],
    ['app', 'src/a.ts', 2],
  ])
  expect(hot.map((o) => o.path)).toEqual(['docs/architecture.md'])
  // two of two open nodes are a pair, not a flood
  // the plan file, which every Issue touches, pairs nobody
  const pair = ['issue_1', 'issue_2'].map((id) => ({ id, repo: 'small', paths: ['docs/plan.yaml', 'src/a.ts'] }))
  expect(overlapsOf(pair)).toEqual({
    overlaps: [{ repo: 'small', path: 'src/a.ts', nodes: ['issue_1', 'issue_2'] }],
    hot: [],
  })
})
