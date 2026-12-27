// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { calls, git, land, masterOf, state, useLandWorld, work } from './land-support.ts'

/** `factory land` against a scratch repo (land-support.ts). A land spawns bun, git and the fakes many times: seconds each on a loaded host. */
setDefaultTimeout(60_000)
useLandWorld()

const answer = (handedOver: boolean) => writeFile(join(state, 'hand-over'), JSON.stringify({ handedOver, why: 'x' }))

describe('factory land before the merge window', () => {
  test('a landing handed to a light session stops the lead with nothing merged and no window held', async () => {
    await answer(true)
    const before = await masterOf()
    const result = await land([], { FACTORY_SESSION: 'lead-7-1' }).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: handover: a light session lands this Issue')
    expect(result.err).not.toContain('holding the merge window')
    expect(await masterOf()).toBe(before)
    expect(await calls()).toContain('factory issue hand-over issue_7 --attempt 1 --format json')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('a light session on the earlier attempt’s branch asks as its own attempt and lands', async () => {
    await answer(false)
    const result = await land([], { FACTORY_SESSION: 'lead-7-2' }).done
    expect(result.code).toBe(0)
    expect(await calls()).toContain('factory issue hand-over issue_7 --attempt 2 --format json')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('a partial land is never handed over: its lead has the rest to build', async () => {
    await answer(true)
    const result = await land(['--partial', 'batch 2 is not landed'], { FACTORY_SESSION: 'lead-7-1' }).done
    expect(result.code).toBe(0)
    expect(await calls()).not.toContain('factory issue hand-over')
  })

  test('an answer of another shape is named on stderr and the land goes on as if not handed over', async () => {
    await writeFile(join(state, 'hand-over'), JSON.stringify({ handedOver: 'yes', why: 'x' }))
    const result = await land([], { FACTORY_SESSION: 'lead-7-1' }).done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: factory issue hand-over answered a shape this CLI does not read')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('a session of another Issue, or none, is never asked about', async () => {
    await answer(true)
    const result = await land([], { FACTORY_SESSION: 'lead-8-1' }).done
    expect(result.code).toBe(0)
    expect(await calls()).not.toContain('factory issue hand-over')
  })
})
