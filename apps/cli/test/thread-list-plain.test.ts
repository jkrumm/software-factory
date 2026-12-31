import { describe, expect, test } from 'bun:test'
import type { ThreadsView } from '@software-factory/contract'
import { threadListPlain } from '../src/plain-forms.ts'

type Item = ThreadsView['threads'][number]

const chat = (over: Partial<Item>): Item =>
  ({
    thread: 1,
    title: 'Chat',
    product: null,
    products: [],
    newProduct: null,
    state: 'open',
    built: 0,
    total: 0,
    new: false,
    pinned: false,
    sentence: 'It talks.',
    ...over,
  }) as Item

const column = (item: Item): string => threadListPlain({ threads: [item] }).split('\t')[1] ?? ''

describe('thread list plain: the product column', () => {
  test('a talk with no product reads "no product"', () => {
    expect(column(chat({}))).toBe('no product')
  })

  test('a chat for a new product with no repo yet prints its name', () => {
    expect(column(chat({ newProduct: 'Ledger' }))).toBe('Ledger')
  })

  test('a chat with a home product prints its slug', () => {
    expect(column(chat({ product: 'mail', products: ['mail'] }))).toBe('mail')
  })

  test('a chat over several products reads "several products"', () => {
    expect(column(chat({ products: ['mail', 'docs'] }))).toBe('several products')
  })
})
