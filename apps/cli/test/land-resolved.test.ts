// heavy: apps/cli/test/landing.paths
import { beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { ACCEPTED_DRIFT_SUFFIX, AcceptedDrift, REVIEWED_TIP_DIR } from '@software-factory/contract'
import { parse } from 'yaml'
import {
  BRANCH,
  COVERED,
  calls,
  dir,
  git,
  land,
  lastAccepted,
  masterOf,
  origin,
  state,
  useLandWorld,
  work,
} from './land-support.ts'
import { DONE, OPEN, row } from './land-row-support.ts'
import { shipReads } from './land-ship-read.ts'

/** `factory land` against a scratch repo (land-support.ts). A land spawns bun, git and the fakes many times: seconds each on a loaded host. */
setDefaultTimeout(60_000)
useLandWorld()

describe('factory land', () => {
  const STALE_FEATURE =
    '{"covered":false,"commits":[{"sha":"abc1234def","subject":"feat: the feature","required":"standard","reason":"stale","related":["rv_one"]}],"uncovered":["abc1234def"],"state":"uncovered"}'

  test('a stale commit that was covered before this run rebased it is laid on the rebase', async () => {
    await writeFile(join(state, 'old-head'), await git(work, 'rev-parse', 'HEAD'))
    await writeFile(join(state, 'covered-before'), COVERED)
    await writeFile(join(state, 'covered'), STALE_FEATURE)
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('(agw review status <id> for rv_one)')
    expect(result.err).toContain("This run's rebase onto origin/master did it to abc1234")
  })

  test('a stale commit with no matching review before the rebase either is not laid on the rebase', async () => {
    await writeFile(join(state, 'old-head'), await git(work, 'rev-parse', 'HEAD'))
    await writeFile(join(state, 'covered-before'), STALE_FEATURE)
    await writeFile(join(state, 'covered'), STALE_FEATURE)
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain("It had no matching review before this run's rebase either")
    expect(result.err).toContain('A conflict-free rebase alone keeps a review')
    expect(result.err).not.toContain('did it to')
  })

  /** The branch edits README.md and pushes it; master edits the same line; the lead then resolves the rebase by hand. */
  async function resolvedByHand(extra?: () => Promise<void>, sides = { mine: 'mine\n', theirs: 'theirs\n' }) {
    await writeFile(join(work, 'README.md'), `app\n${sides.mine}`)
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '-m', 'docs: the readme')
    await git(work, 'push', '--quiet', '--force', 'origin', BRANCH)
    const tip = await git(work, 'rev-parse', 'HEAD')
    const other = join(dir, 'other')
    await git(other, 'pull', '--quiet', 'origin', 'master')
    await writeFile(join(other, 'README.md'), `app\n${sides.theirs}`)
    await git(other, 'commit', '--quiet', '-am', 'docs: theirs')
    await git(other, 'push', '--quiet', 'origin', 'master')
    await git(work, 'fetch', '--quiet', 'origin', 'master')
    await git(work, 'rebase', 'origin/master').catch(() => '')
    await writeFile(join(work, 'README.md'), `app\n${sides.mine}`)
    await git(work, 'add', '.')
    await git(work, '-c', 'core.editor=true', 'rebase', '--continue')
    await extra?.()
    await writeFile(join(state, 'old-head'), tip)
    await writeFile(join(state, 'covered-before'), COVERED)
    await writeFile(join(state, 'covered'), STALE_FEATURE)
  }

  test('a hand-resolved conflict in files the base changed keeps the review of the pushed tip', async () => {
    await resolvedByHand()
    const result = await land().done
    expect(result.err).toContain('a conflict-only resolution keeps the review of the pushed tip')
    expect(result.err).toContain('(README.md)')
    expect(result.err).not.toContain('landed without a review')
    expect(result.code).toBe(0)
  })

  test('the record the land leaves makes the ship read the resolved range as covered', async () => {
    await resolvedByHand()
    expect((await land().done).code).toBe(0)
    const record = await lastAccepted()
    if (!('kind' in record)) throw new Error('not a resolution record')
    const { base, tip, head } = record
    expect(head).toBe(await masterOf())
    const reviewed = `${await git(work, 'merge-base', tip, base)}..${tip}`
    const read = await shipReads({ base, head, reviewed, stale: () => true })
    expect(read.stale).toEqual(['feat: the feature', 'docs: the readme'])
    expect(read.status).toBe('covered')
    // the server checks the head itself: a line the resolution did not have keeps nothing
    await writeFile(join(work, 'README.md'), 'app\nmine\nbrand new\n')
    await git(work, 'commit', '--quiet', '--amend', '-a', '--no-edit')
    const forged = await git(work, 'rev-parse', 'HEAD')
    const kept = join(work, '.git', REVIEWED_TIP_DIR, `7${ACCEPTED_DRIFT_SUFFIX}`)
    await writeFile(kept, `${JSON.stringify({ ...record, head: forged })}\n`)
    expect((await shipReads({ base, head: forged, reviewed, stale: () => true })).status).toBe('uncovered')
  })

  test('a resolution that adds a line to a file the base changed outside the conflict needs its review', async () => {
    await resolvedByHand(async () => {
      await writeFile(join(work, 'other.txt'), 'other\nmore\n')
      await git(work, 'commit', '--quiet', '--amend', '-a', '--no-edit')
    })
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
  })

  test("a resolution that drops the base's side of a conflict and keeps both sides is kept", async () => {
    await resolvedByHand(async () => {
      await writeFile(join(work, 'README.md'), 'app\ntheirs\nmine\n')
      await git(work, 'commit', '--quiet', '--amend', '-a', '--no-edit')
    })
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('a conflict-only resolution keeps the review of the pushed tip')
  })

  test('a reordered union of the conflicting lines keeps the review at land', async () => {
    await resolvedByHand(
      async () => {
        await writeFile(join(work, 'README.md'), 'app\na\nb\nc\nd\n')
        await git(work, 'commit', '--quiet', '--amend', '-a', '--no-edit')
      },
      { mine: 'b\nd\n', theirs: 'a\nc\n' },
    )
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('a conflict-only resolution keeps the review of the pushed tip')
  })

  test('a resolution that adds a new line to a file the base changed needs its review', async () => {
    await resolvedByHand(async () => {
      await writeFile(join(work, 'README.md'), 'app\nmine\nbrand new\n')
      await git(work, 'commit', '--quiet', '--amend', '-a', '--no-edit')
    })
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
  })

  test('a file the base added that the resolution rewrites needs its review', async () => {
    await resolvedByHand(async () => {
      await git(work, 'checkout', 'factory/7-1', '--', '.')
      await writeFile(join(work, 'other.txt'), 'dropped\n')
      await git(work, 'commit', '--quiet', '--amend', '-a', '--no-edit')
    })
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
  })

  test('a mode change on a file in a resolved range needs its review', async () => {
    await resolvedByHand(async () => {
      await chmod(join(work, 'README.md'), 0o755)
      await git(work, 'commit', '--quiet', '--amend', '-a', '--no-edit')
    })
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
  })

  test('a run again after a refused merge keeps the review it accepted before', async () => {
    await resolvedByHand()
    await writeFile(join(state, 'merge-refused'), '')
    const first = await land().done
    expect(first.code).toBe(1)
    expect(first.err).toContain('a conflict-only resolution keeps the review of the pushed tip')
    await rm(join(state, 'merge-refused'))
    const second = await land().done
    expect(second.err).toContain('a conflict-only resolution keeps the review of the pushed tip')
    expect(second.code).toBe(0)
  })

  test('a file that is not UTF-8 in a resolved range needs its review', async () => {
    await resolvedByHand(async () => {
      await writeFile(join(work, 'README.md'), Buffer.concat([Buffer.from('app\nmine\n'), Buffer.from([0xe9, 0x0a])]))
      await git(work, 'commit', '--quiet', '--amend', '-a', '--no-edit')
    })
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
  })

  test('a file that starts with a single byte order mark in a resolved range needs its review', async () => {
    await resolvedByHand(async () => {
      await writeFile(
        join(work, 'README.md'),
        Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('app\nmine\n')]),
      )
      await git(work, 'commit', '--quiet', '--amend', '-a', '--no-edit')
    })
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
  })

  test('a range of several commits kept by a rebase merge is not kept', async () => {
    await resolvedByHand()
    const result = await land(['--method', 'rebase']).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
  })

  test('a pushed tip whose own range is not covered keeps nothing', async () => {
    await resolvedByHand()
    await writeFile(join(state, 'covered-before'), STALE_FEATURE)
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
  })

  test('a resolution that also edits a file the base did not change needs its review', async () => {
    await resolvedByHand(async () => {
      await writeFile(join(work, 'feature.txt'), 'one\ntwo\n')
      await git(work, 'commit', '--quiet', '--amend', '-a', '--no-edit')
    })
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
  })
})

const STALE =
  '{"covered":false,"commits":[{"sha":"abc1234def","subject":"feat: a route","required":"standard","reason":"stale"}],"uncovered":["abc1234def"],"state":"uncovered"}'
const MAKEFILE = 'merge-regenerate:\n\t@ls routes > table.txt\n'

describe('factory land with generated files', () => {
  const other = () => join(dir, 'other')

  async function commit(cwd: string, message: string, files: Record<string, string>): Promise<void> {
    await mkdir(join(cwd, 'routes'), { recursive: true })
    for (const [path, text] of Object.entries(files)) await writeFile(join(cwd, path), text)
    await git(cwd, 'add', '.')
    await git(cwd, 'commit', '--quiet', '-m', message)
  }

  const masterGains = async (route: string, table: string) => {
    await git(other(), 'pull', '--quiet', 'origin', 'master')
    await commit(other(), `feat: route ${route}`, { [`routes/${route}`]: '', 'table.txt': table })
    await git(other(), 'push', '--quiet', 'origin', 'master')
  }

  /** The branch adds route `b` and its table; master gains `a` at the same lines, as a lead ahead in the line does. */
  beforeEach(async () => {
    await git(other(), 'pull', '--quiet', 'origin', 'master')
    await commit(other(), 'chore: the table', {
      Makefile: MAKEFILE,
      '.gitattributes': 'table.txt merge=generated\n',
      'routes/z': '',
      'table.txt': 'z\n',
    })
    await git(other(), 'push', '--quiet', 'origin', 'master')
    await git(work, 'fetch', '--quiet', 'origin', 'master')
    await git(work, 'rebase', '--quiet', 'origin/master')
    await commit(work, 'feat: a route', { 'routes/b': '', 'table.txt': 'b\nz\n' })
    await git(work, 'push', '--quiet', '--force', 'origin', BRANCH)
    await masterGains('a', 'a\nz\n')
    await writeFile(join(state, 'old-head'), await git(work, 'rev-parse', 'HEAD'))
    await writeFile(join(state, 'covered-before'), COVERED)
    await writeFile(join(state, 'covered'), STALE)
  })

  const tableOnMaster = () => git(origin, 'show', 'refs/heads/master:table.txt')

  test('the rebase regenerates, commits and keeps the review, with no manual step', async () => {
    const result = await land().done
    expect(result.err).toContain('rebase: regenerated and committed table.txt')
    expect(result.err).toContain('generated files are the only change since the reviewed head')
    expect(result.err).not.toContain('landed without a review')
    expect(result.code).toBe(0)
    expect(await tableOnMaster()).toBe('a\nb\nz')
    // what the ship's review read goes by, after the land has dropped its own records
    const kept = await readFile(join(work, '.git', REVIEWED_TIP_DIR, `7${ACCEPTED_DRIFT_SUFFIX}`), 'utf8')
    expect(AcceptedDrift.parse(JSON.parse(kept.split('\n')[0] ?? ''))).toMatchObject({
      tip: await readFile(join(state, 'old-head'), 'utf8').then((sha) => sha.trim()),
      head: await masterOf(),
    })
  })

  test('a default branch that moves again during the CI wait is regenerated again, on the same review', async () => {
    await writeFile(
      join(state, 'on-checks'),
      `cd '${other()}' && git pull -q origin master && touch routes/c && printf 'a\\nc\\nz\\n' > table.txt && git add . && git commit -qm 'feat: route c' && git push -q origin master\n`,
    )
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await tableOnMaster()).toBe('a\nb\nc\nz')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  // Issue 5529's range: a reviewed feature and two fixes, a regenerate commit, a base that moves again in the CI wait,
  // and a ledger that calls the feature and the regenerate commit uncovered once they have landed.
  test('the record the land leaves makes the ship read the landed range as covered', async () => {
    await commit(work, 'fix: a first finding', { 'routes/b': 'one\n' })
    await commit(work, 'fix: a second finding', { 'routes/b': 'two\n' })
    await git(work, 'push', '--quiet', '--force', 'origin', BRANCH)
    await writeFile(join(state, 'old-head'), await git(work, 'rev-parse', 'HEAD'))
    await writeFile(
      join(state, 'on-checks'),
      `cd '${other()}' && git pull -q origin master && touch routes/c && printf 'a\\nc\\nz\\n' > table.txt && git add . && git commit -qm 'feat: route c' && git push -q origin master\n`,
    )
    expect((await land().done).code).toBe(0)

    const record = await lastAccepted()
    if ('kind' in record) throw new Error('not a drift record')
    const { from, tip, base, head } = record
    expect(head).toBe(await masterOf())
    const read = await shipReads({
      base,
      head,
      reviewed: `${from}..${tip}`,
      stale: (subject) => !subject.startsWith('fix: '),
    })
    expect(read.stale).toEqual(['feat: the feature', 'feat: a route', 'chore: regenerate after rebase'])
    expect(read.status).toBe('covered')
  })

  test('a hand-resolved conflict keeps its review through a rebase that regenerates', async () => {
    await commit(work, 'feat: notes', { 'README.md': 'mine\n' })
    await git(work, 'reset', '--quiet', '--soft', 'HEAD~2')
    await git(work, 'commit', '--quiet', '-m', 'feat: a route')
    await git(work, 'push', '--quiet', '--force', 'origin', BRANCH)
    await writeFile(join(state, 'old-head'), await git(work, 'rev-parse', 'HEAD'))
    await commit(other(), 'feat: their notes', { 'README.md': 'theirs\n' })
    await git(other(), 'push', '--quiet', 'origin', 'master')
    await git(work, 'fetch', '--quiet', 'origin', 'master')
    await git(work, '-c', 'merge.generated.driver=true', 'rebase', 'origin/master').catch(() => '')
    await writeFile(join(work, 'README.md'), 'theirs\nmine\n')
    await writeFile(join(work, 'table.txt'), 'a\nb\nz\n')
    await git(work, 'add', '.')
    await git(work, '-c', 'core.editor=true', 'rebase', '--continue')
    await writeFile(
      join(state, 'on-checks'),
      `cd '${other()}' && git pull -q origin master && touch routes/c && printf 'a\\nc\\nz\\n' > table.txt && git add . && git commit -qm 'feat: route c' && git push -q origin master\n`,
    )
    const result = await land().done
    expect(result.err).toContain('rebase: regenerated and committed table.txt')
    expect(result.err.split('a conflict-only resolution keeps the review')).toHaveLength(3)
    expect(result.code).toBe(0)
    expect(await tableOnMaster()).toBe('a\nb\nc\nz')
  })

  test('a reviewed range agw does not cover is no keeper of a review', async () => {
    await writeFile(join(state, 'covered-before'), STALE)
    const result = await land().done
    expect(result.err).toContain('land: review: refused')
    expect(result.code).toBe(1)
  })

  test('a rule that changes a file not marked generated refuses', async () => {
    await writeFile(join(work, 'Makefile'), 'merge-regenerate:\n\t@ls routes > table.txt; echo x >> README.md\n')
    await git(work, 'commit', '--quiet', '-am', 'chore: a rule that strays')
    const result = await land().done
    expect(result.err).toContain('text outside the blocks of a merge=generated-blocks file: README.md')
    expect(result.code).toBe(1)
  })
})

describe('factory land with generated blocks', () => {
  const other = () => join(dir, 'other')
  const block = (routes: string) => `<!-- routes:start -->\n${routes}<!-- routes:end -->\n`
  const doc = (head: string, routes: string, tail: string) => `${head}\n\n${block(routes)}\nbetween\n\n${tail}\n`
  const RULE = [
    'merge-regenerate:',
    "\t@{ sed '/<!-- routes:start -->/q' words.md; ls routes; sed -n '/<!-- routes:end -->/,$$p' words.md; } > words.new",
    '\t@mv words.new words.md',
    '',
  ].join('\n')

  async function add(cwd: string, message: string, files: Record<string, string>): Promise<void> {
    await mkdir(join(cwd, 'routes'), { recursive: true })
    for (const [path, text] of Object.entries(files)) await writeFile(join(cwd, path), text)
    await git(cwd, 'add', '.')
    await git(cwd, 'commit', '--quiet', '-m', message)
  }

  beforeEach(async () => {
    await git(other(), 'pull', '--quiet', 'origin', 'master')
    await add(other(), 'chore: the words', {
      Makefile: RULE,
      '.gitattributes': 'words.md merge=generated-blocks\n',
      'routes/z': '',
      'words.md': doc('head', 'z\n', 'tail'),
    })
    await git(other(), 'push', '--quiet', 'origin', 'master')
    await git(work, 'fetch', '--quiet', 'origin', 'master')
    await git(work, 'rebase', '--quiet', 'origin/master')
    await add(work, 'feat: a route', { 'routes/b': '', 'words.md': doc('head', 'b\nz\n', 'my tail') })
    await git(work, 'push', '--quiet', '--force', 'origin', BRANCH)
    await add(other(), 'feat: route a', { 'routes/a': '', 'words.md': doc('their head', 'a\nz\n', 'tail') })
    await git(other(), 'push', '--quiet', 'origin', 'master')
    await writeFile(join(state, 'old-head'), await git(work, 'rev-parse', 'HEAD'))
    await writeFile(join(state, 'covered-before'), COVERED)
    await writeFile(join(state, 'covered'), STALE)
  })

  test('both sides changing a block and their own lines lands on the reviewed head with no manual step', async () => {
    const result = await land().done
    expect(result.err).toContain('rebase: regenerated and committed words.md')
    expect(result.err).toContain('generated files are the only change since the reviewed head')
    expect(result.code).toBe(0)
    expect(`${await git(origin, 'show', 'refs/heads/master:words.md')}\n`).toBe(
      doc('their head', 'a\nb\nz\n', 'my tail'),
    )
  })

  test('a written line both sides changed is still a conflict', async () => {
    await add(other(), 'docs: their tail', { 'words.md': doc('their head', 'a\nz\n', 'their tail') })
    await git(other(), 'push', '--quiet', 'origin', 'master')
    const result = await land().done
    expect(result.err).toContain('land: rebase: refused')
    expect(result.code).toBe(1)
  })
})

describe('factory land that renumbered a migration', () => {
  const MIGRATIONS = 'apps/server/migrations'

  /** master took 0003 after the branch made its own and pushed it. */
  test('the record the land leaves makes the ship read the renamed range as covered', async () => {
    const guard = join(import.meta.dir, '..', '..', '..', 'scripts', 'merge-guard.ts')
    await writeFile(join(work, 'Makefile'), `merge-renumber:\n\t@bun ${guard} --renumber\n`)
    await mkdir(join(work, MIGRATIONS), { recursive: true })
    await writeFile(join(work, MIGRATIONS, '0003_mine.sql'), 'select 1;\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '-m', 'feat: a migration')
    await git(work, 'push', '--quiet', '--force', 'origin', BRANCH)
    const other = join(dir, 'other')
    await mkdir(join(other, MIGRATIONS), { recursive: true })
    await writeFile(join(other, MIGRATIONS, '0003_theirs.sql'), 'select 3;\n')
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', 'feat: theirs')
    await git(other, 'push', '--quiet', 'origin', 'master')
    await writeFile(join(state, 'covered-before'), COVERED)
    await writeFile(join(state, 'covered'), STALE)
    await writeFile(join(state, 'stale-at-head'), '')
    const result = await land().done
    expect(result.err).toContain('the migration renames are the only change')
    expect(result.code).toBe(0)

    const record = await lastAccepted()
    if ('kind' in record) throw new Error('not a drift record')
    const { from, tip, base, head } = record
    expect(head).toBe(await masterOf())
    const read = await shipReads({ base, head, reviewed: `${from}..${tip}`, stale: () => true })
    expect(read.stale).toEqual(['feat: the feature', 'feat: a migration'])
    expect(read.status).toBe('covered')
  })
})

describe('factory land with a basalt record both sides changed', () => {
  const other = () => join(dir, 'other')

  /** A basalt-ui that records one seam per page of the install root, as `lint --stats` records the sources. */
  const CLI = `#!/bin/sh
mkdir -p .basalt && ls pages | sed 's/^/seam cell pages\\//' > .basalt/record.txt
echo '.basalt/record.txt: written; commit it'
`

  async function write(cwd: string, files: Record<string, string>): Promise<void> {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(cwd, path)), { recursive: true })
      await writeFile(join(cwd, path), text)
    }
  }

  async function commit(cwd: string, message: string, files: Record<string, string>): Promise<void> {
    await write(cwd, files)
    await git(cwd, 'add', '--all', '--', ...Object.keys(files))
    await git(cwd, 'commit', '--quiet', '-m', message)
  }

  const lines = (app: string, ...pages: string[]) => ({
    [`${app}.basalt/record.txt`]: pages.map((page) => `seam cell pages/${page}\n`).join(''),
  })

  test('a record with no basalt-ui still conflicts beside one that is rewritten', async () => {
    const files = (page: string) => ({
      [`web/pages/${page}`]: '',
      ...lines('web/', page, 'z'),
      ...lines('bare/', page, 'z'),
    })
    await git(other(), 'pull', '--quiet', 'origin', 'master')
    await commit(other(), 'chore: the records', { 'web/pages/z': '', ...lines('web/', 'z'), ...lines('bare/', 'z') })
    await git(other(), 'push', '--quiet', 'origin', 'master')
    await git(work, 'fetch', '--quiet', 'origin', 'master')
    await git(work, 'rebase', '--quiet', 'origin/master')
    await write(work, { 'web/node_modules/.bin/basalt-ui': CLI })
    await chmod(join(work, 'web/node_modules/.bin/basalt-ui'), 0o755)
    await commit(work, 'feat: a page', files('b'))
    await git(work, 'push', '--quiet', '--force', 'origin', BRANCH)
    await commit(other(), 'feat: another page', files('a'))
    await git(other(), 'push', '--quiet', 'origin', 'master')

    const result = await land().done

    expect(result.err).toContain('bare/.basalt/record.txt changed on both sides and no basalt-ui is installed')
    expect(result.err).toContain('stopped on a conflict')
    expect(result.code).toBe(1)
  })

  // the install root holds the record; its CLI is its own (`bin` = the root) or a workspace package's
  test.each([
    { layout: 'an app with its own install', app: 'web/', bin: 'web/' },
    { layout: 'a workspace whose package holds the CLI', app: '', bin: 'apps/console/' },
  ])('$layout: the record is rewritten and the review kept', async ({ app, bin }) => {
    await git(other(), 'pull', '--quiet', 'origin', 'master')
    await commit(other(), 'chore: the record', {
      [`${bin}package.json`]: '{}\n',
      [`${app}pages/z`]: '',
      ...lines(app, 'z'),
    })
    await git(other(), 'push', '--quiet', 'origin', 'master')
    await git(work, 'fetch', '--quiet', 'origin', 'master')
    await git(work, 'rebase', '--quiet', 'origin/master')
    await write(work, { [`${bin}node_modules/.bin/basalt-ui`]: CLI })
    await chmod(join(work, `${bin}node_modules/.bin/basalt-ui`), 0o755)
    await commit(work, 'feat: a page', { [`${app}pages/b`]: '', ...lines(app, 'b', 'z') })
    await git(work, 'push', '--quiet', '--force', 'origin', BRANCH)
    await commit(other(), 'feat: another page', { [`${app}pages/a`]: '', ...lines(app, 'a', 'z') })
    await git(other(), 'push', '--quiet', 'origin', 'master')
    await writeFile(join(state, 'old-head'), await git(work, 'rev-parse', 'HEAD'))
    await writeFile(join(state, 'covered-before'), COVERED)
    await writeFile(join(state, 'covered'), STALE)

    const result = await land().done

    expect(result.err).toContain(`rebase: regenerated and committed ${app}.basalt/record.txt`)
    expect(result.err).toContain('generated files are the only change since the reviewed head')
    expect(result.code).toBe(0)
    expect(await git(origin, 'show', `refs/heads/master:${app}.basalt/record.txt`)).toBe(
      'seam cell pages/a\nseam cell pages/b\nseam cell pages/z',
    )
  })
})

describe('factory land: the row of the landed Issue, read by the ship', () => {
  test('moves to done/ with issue and outcome inside the squashed commit, and the ship reads it as reviewed', async () => {
    await row()
    await writeFile(join(state, 'squash'), '')
    const result = await land().done
    expect(result.err).toContain(`land: row: moved ${OPEN} to done/ (issue_7), committed`)
    expect(result.code).toBe(0)
    const after = await masterOf()
    const stat = await git(origin, 'show', '--stat=200', '--no-renames', '--format=', after)
    for (const path of ['feature.txt', OPEN, DONE]) expect(stat).toContain(path)
    const moved = parse(await git(origin, 'show', `${after}:${DONE}`)) as Record<string, unknown>
    expect(moved).toMatchObject({ title: 'A row', issue: 7, outcome: 'done', facts: { why: 'because' } })
    expect(await calls()).toContain('factory plan check docs/plan\n')

    const base = await git(work, 'rev-parse', `${after}^`)
    const reviewed = `${base}..${await git(work, 'rev-parse', 'HEAD')}`
    const read = await shipReads({ base, head: after, reviewed, stale: () => true })
    expect(read.status).toBe('covered')
  })
})
