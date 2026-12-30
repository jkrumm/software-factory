import { expect, test } from 'bun:test'
import { RequestPage } from '@software-factory/contract'
import { clientHeaders, pageOf } from '../src/lib/client.ts'

const ADDRESSES: Record<RequestPage, string> = {
  overview: '/',
  yours: '/yours/sitting',
  work: '/work/flow',
  results: '/results/changes/act-1',
  limits: '/limits/machines',
  documents: '/artifacts/artifact_01a2',
  chats: '/chats',
  chat: '/chats/42/flow',
  change: '/issues/5128',
  product: '/products/factory',
  figures: '/factory',
  other: '/agents/lead-1-1',
}

test('each page name has an address, and an unknown one is other', () => {
  for (const page of RequestPage.options) expect(pageOf(ADDRESSES[page]), page).toBe(page)
  expect(pageOf('/nowhere')).toBe('other')
  expect(pageOf('/constructor')).toBe('other')
})

test('outside a browser the headers name the console on no page', () => {
  expect(clientHeaders()).toEqual({
    'x-factory-client': 'console',
    'x-factory-page': 'other',
    'x-factory-bundle': '',
  })
})
