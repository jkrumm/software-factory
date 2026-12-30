// Who asks: the three headers every read carries, for counting alone (`contract/request-client.ts`).

import { BUNDLE_HEADER, CLIENT_HEADER, PAGE_HEADER, type RequestPage } from '@software-factory/contract'
import { BUILD_ID } from './build.ts'

/** The first path segment of each page's addresses; an address none names is `other`. */
const PAGES: Record<string, RequestPage> = {
  '': 'overview',
  yours: 'yours',
  work: 'work',
  results: 'results',
  limits: 'limits',
  documents: 'documents',
  artifacts: 'documents',
  chats: 'chats',
  issues: 'change',
  products: 'product',
  projects: 'product',
  factory: 'figures',
}

export function pageOf(pathname: string): RequestPage {
  const [root, first = '', second] = pathname.split('/')
  if (root !== '' || pathname === '') return 'other'
  if (first === 'chats' && second) return 'chat'
  return Object.hasOwn(PAGES, first) ? (PAGES[first] as RequestPage) : 'other'
}

export const clientHeaders = (): Record<string, string> => ({
  [CLIENT_HEADER]: globalThis.navigator?.webdriver ? 'test' : 'console',
  [PAGE_HEADER]: pageOf(globalThis.location?.pathname ?? ''),
  [BUNDLE_HEADER]: BUILD_ID,
})
