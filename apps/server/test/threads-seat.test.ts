import { describe, expect, test } from 'bun:test'
import { seatRepos, threadSeat } from '../src/domains/threads/seat.ts'

const reposOf = (product: string): string[] =>
  ({ argo: ['argo'], basalt: ['basalt-ui', 'basalt-server'], empty: [] as string[] })[product] ?? []

test('a tool that opens a dialog is refused by the seat itself, whatever the account says', () => {
  const seat = threadSeat({ thread: 3, repos: ['argo'], checkout: '/src/argo', factory: '/src/f', dataDir: '/data' })
  expect(seat.member.disallowedTools).toEqual(['AskUserQuestion', 'EnterPlanMode', 'ExitPlanMode'])
})

describe('the repos of a chat', () => {
  test('its home product leads, and every product it touches follows, each repo once', () => {
    expect(seatRepos({ product: 'basalt', products: ['basalt', 'argo'] }, reposOf, 'software-factory')).toEqual({
      home: 'basalt-ui',
      repos: ['basalt-ui', 'basalt-server', 'argo'],
    })
  })

  test('a chat over several products, and a product with no repo, start in the factory', () => {
    expect(seatRepos({ product: null, products: ['argo', 'basalt'] }, reposOf, 'software-factory')).toEqual({
      home: 'software-factory',
      repos: ['argo', 'basalt-ui', 'basalt-server'],
    })
    expect(seatRepos({ product: 'empty', products: ['empty'] }, reposOf, 'software-factory')).toEqual({
      home: 'software-factory',
      repos: ['software-factory'],
    })
  })
})
