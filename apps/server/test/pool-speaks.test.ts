import { describe, expect, test } from 'bun:test'
import { poolSpeaks } from '../src/domains/capacity/pool-speaks.ts'

const NOW = new Date('2026-12-26T12:00:00.000Z')

type Status = Parameters<typeof poolSpeaks>[0]
type Row = NonNullable<Status['health']>['rows'][number]

const quiet = (rows: Row[]): Status => ({
  accounts: [],
  health: { at: NOW.toISOString(), rows },
  pool: { runs_out: { usual: null, busy: null }, each: [] } as unknown as Status['pool'],
})

const failed = (check: Row['check']): Row => ({ machine: 'm', id: 'a', check, state: 'fail', detail: check, fix: null })

describe('poolSpeaks on the health rows', () => {
  test('a machine out of reach says nothing about the accounts', () => {
    expect(poolSpeaks(quiet([failed('reach')]), true, NOW)).toBe(false)
  })

  test('a failing login and a blocked subscription are for his hands', () => {
    expect(poolSpeaks(quiet([failed('login')]), false, NOW)).toBe(true)
    expect(poolSpeaks(quiet([failed('quota')]), false, NOW)).toBe(true)
  })
})
