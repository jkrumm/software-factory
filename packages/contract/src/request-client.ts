import { z } from 'zod'

/**
 * Who asked, in three headers the server puts on the request's span (`docs/operations.md` "Spans."). They are for counting
 * alone: no answer, right or redaction depends on them. A value outside its list leaves its attribute out.
 */
export const CLIENT_HEADER = 'x-factory-client'
export const PAGE_HEADER = 'x-factory-page'
export const BUNDLE_HEADER = 'x-factory-bundle'

export const RequestClient = z.enum(['console', 'herdr', 'test'])
export type RequestClient = z.infer<typeof RequestClient>

export const RequestPage = z.enum([
  'overview',
  'yours',
  'work',
  'results',
  'limits',
  'documents',
  'chats',
  'chat',
  'change',
  'product',
  'figures',
  'other',
])
export type RequestPage = z.infer<typeof RequestPage>

/** The id of the Console's build. */
export const RequestBundle = z.string().regex(/^[a-z0-9]{1,12}$/)
