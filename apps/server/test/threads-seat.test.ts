import { describe, expect, test } from 'bun:test'
import { seatRepos } from '../src/domains/threads/seat.ts'

const reposOf = (product: string): string[] =>
  ({ argo: ['argo'], basalt: ['basalt-ui', 'basalt-server'], empty: [] as string[] })[product] ?? []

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
