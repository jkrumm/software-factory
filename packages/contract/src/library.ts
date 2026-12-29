import * as z from 'zod'
import { ArtifactPlan, ArtifactWriter } from './checkpoints.ts'

/**
 * The library (`GET /v1/library`, `factory read library`, `apps/server/src/read/library.ts`): the documents in one order:
 * open again, current by plan, what asks him, his open and lately answered comments, and what is past. A collection with a
 * lead page is one document, shown as its lead page. The agents' own documents stand apart, counted and listed on request.
 */

export const LibraryQuery = z.object({
  product: z.string().min(1).max(200).optional(),
  past: z.enum(['true', 'false']).optional().describe('list the past documents by month, not their number alone'),
  agents: z.enum(['true', 'false']).optional().describe("list the agents' own documents, not their number alone"),
})

export const LibraryDocument = z
  .strictObject({
    id: z.string(),
    title: z.string(),
    kind: z.enum(['plan', 'study', 'pictures', 'choice', 'record']),
    sentence: z.string().describe('the first paragraph after the title, at most 160 characters; empty when unknown'),
    minutes: z.number().int().describe('to read it: its words over 220, at least 1'),
    at: z.string().describe('its newest revision, an ISO timestamp'),
    mark: z.enum(['new', 'changed']).nullable().describe('new: he never opened it; changed: since he opened it'),
    openedAt: z.string().nullable(),
    writer: ArtifactWriter.nullable(),
    plans: z.array(ArtifactPlan),
    product: z.string().nullable(),
    writtenFor: z
      .number()
      .int()
      .nullable()
      .describe('the steps its plan had when the newest revision was written; null when unknown'),
    pages: z.number().int().describe('1, or the pages of its collection'),
  })
  .meta({ id: 'LibraryDocument' })

export const LibraryPlan = z
  .strictObject({
    plan: z.string().nullable().describe('<project>/<plan>; null for the documents of a product without a plan'),
    name: z.string().nullable(),
    product: z.string().nullable(),
    state: z.enum(['later', 'over', 'proving', 'building', 'waiting']).nullable(),
    built: z.number().int(),
    total: z.number().int(),
    documents: z.array(LibraryDocument),
    measurements: z.array(z.strictObject({ id: z.string(), title: z.string(), sentence: z.string(), at: z.string() })),
  })
  .meta({ id: 'LibraryPlan' })

export const LibraryModel = z
  .strictObject({
    at: z.string(),
    again: z.array(LibraryDocument).describe('the four he opened last'),
    current: z.array(LibraryPlan).describe('by plan, the plan with the newest document first; without a plan last'),
    asks: z.array(LibraryDocument),
    comments: z
      .array(
        z.strictObject({
          id: z.string(),
          title: z.string(),
          count: z.number().int().describe('his comments without an answer'),
          applied: z.number().int(),
          deferred: z.number().int(),
          declined: z.number().int(),
          since: z.string().describe('the oldest one without an answer, else the newest comment or answer'),
        }),
      )
      .describe('documents with a comment of his that is open, or that he made in the last 14 days; open ones first'),
    products: z.array(z.string()).describe('every product that has a document, unfiltered'),
    agents: z
      .strictObject({ count: z.number().int(), documents: z.array(LibraryDocument).optional() })
      .describe(
        "what agents wrote for agents: specs, an Issue's evidence and the measured figures of plan rows, newest first; never marked new",
      ),
    past: z.strictObject({
      count: z.number().int(),
      months: z.array(z.strictObject({ month: z.string(), documents: z.array(LibraryDocument) })).optional(),
    }),
  })
  .meta({ id: 'LibraryModel' })

export type LibraryDocument = z.infer<typeof LibraryDocument>
export type LibraryPlan = z.infer<typeof LibraryPlan>
export type LibraryModel = z.infer<typeof LibraryModel>
