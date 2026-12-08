import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { chmod, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ACCEPTED_DRIFT_SUFFIX, REVIEWED_TIP_DIR } from '@software-factory/contract'
import {
  BRANCH,
  COVERED,
  dir,
  git,
  land,
  lastAccepted,
  masterOf,
  shipReads,
  state,
  useLandWorld,
  work,
} from './land-support.ts'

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
