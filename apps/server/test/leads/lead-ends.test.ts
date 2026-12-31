import { describe, expect, test } from 'bun:test'
import { endedLeadsAmong } from '../../src/app/leads.ts'
import type { IssueId } from '../../src/kernel/ids.ts'

type Stub = { state: 'working' | 'closed'; attempt: number; repo: string }

/** A loader that knows the Issues in `stubs`; every id it is asked for is recorded. */
function loaderOf(stubs: Record<number, Stub | null>) {
  const asked: string[] = []
  const load = async (id: IssueId) => {
    asked.push(id)
    const stub = stubs[Number(id.slice('issue_'.length))]
    return stub ? { issue: stub } : null
  }
  return { asked, load }
}

describe('the ended lead checkouts', () => {
  test('a key that names no Issue is skipped, and the ended checkouts beside it are still read', async () => {
    const { asked, load } = loaderOf({
      5: { state: 'closed', attempt: 1, repo: 'software-factory' },
      6: { state: 'working', attempt: 1, repo: 'software-factory' },
    })
    const ended = await endedLeadsAmong(['0-1', '5-1', '6-1'], load)
    expect(ended).toEqual([{ key: '5-1', repo: 'software-factory' }])
    expect(asked).toEqual(['issue_5', 'issue_6'])
  })

  test('a checkout whose Issue is on a later attempt has ended, and an open one of the same attempt has not', async () => {
    const { load } = loaderOf({
      7: { state: 'working', attempt: 2, repo: 'software-factory' },
      8: { state: 'working', attempt: 1, repo: 'software-factory' },
    })
    expect(await endedLeadsAmong(['7-1', '8-1'], load)).toEqual([{ key: '7-1', repo: 'software-factory' }])
  })

  test('a checkout whose Issue cannot be read is kept, and the rest are read', async () => {
    const { load } = loaderOf({ 9: { state: 'closed', attempt: 1, repo: 'software-factory' } })
    expect(await endedLeadsAmong(['8-1', '9-1'], load)).toEqual([{ key: '9-1', repo: 'software-factory' }])
  })

  test('a key whose number is beyond an Issue number is skipped, not thrown on', async () => {
    const { asked, load } = loaderOf({})
    expect(await endedLeadsAmong(['99999999999999999999-1', '0-0'], load)).toEqual([])
    expect(asked).toEqual([])
  })
})
