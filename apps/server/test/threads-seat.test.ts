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
    expect(
      seatRepos({ product: 'basalt', products: ['basalt', 'argo'], newProduct: null }, reposOf, 'software-factory'),
    ).toEqual({
      home: 'basalt-ui',
      repos: ['basalt-ui', 'basalt-server', 'argo'],
    })
  })

  test('a chat over several products, and a product with no repo, start in the factory', () => {
    expect(
      seatRepos({ product: null, products: ['argo', 'basalt'], newProduct: null }, reposOf, 'software-factory'),
    ).toEqual({
      home: 'software-factory',
      repos: ['argo', 'basalt-ui', 'basalt-server'],
    })
    expect(seatRepos({ product: 'empty', products: ['empty'], newProduct: null }, reposOf, 'software-factory')).toEqual(
      {
        home: 'software-factory',
        repos: ['software-factory'],
      },
    )
  })
})

test('a talk starts in his notes, reads the factory too, and has its own charter', () => {
  expect(seatRepos({ product: null, products: [], newProduct: null }, reposOf, 'software-factory')).toEqual({
    home: 'brain',
    repos: ['brain', 'software-factory'],
  })
  const seat = (talk: boolean) =>
    threadSeat({ thread: 3, talk, repos: ['brain'], checkout: '/src/brain', factory: '/src/f', dataDir: '/data' })
  expect(seat(true).charterParts).toEqual(['/src/f/config/thread/talk.md', '/src/f/config/thread/words.md'])
  expect(seat(false).charterParts).toEqual(['/src/f/config/thread/charter.md', '/src/f/config/thread/words.md'])
})

test('a chat for a product that has no repo yet is no talk', () => {
  expect(seatRepos({ product: null, products: [], newProduct: 'Kiosk' }, reposOf, 'software-factory')).toEqual({
    home: 'software-factory',
    repos: ['software-factory'],
  })
})
