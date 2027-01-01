import * as z from 'zod'

/** The limits of `limits.ts` an Issue can cure: `quiet`, `idle`, `other` and `unknown` name no thing to repair. */
export const CURE_LIMITS = ['memory', 'accounts', 'places', 'merge', 'ci', 'processor', 'ramp'] as const
export type CureLimitKind = (typeof CURE_LIMITS)[number]

/** A limit, of one project where it says one. */
export interface CureLimit {
  kind: CureLimitKind
  project: string | null
}

export const isCureLimit = (kind: string): kind is CureLimitKind => (CURE_LIMITS as readonly string[]).includes(kind)

/** A cure of one project says nothing about another's limit; a limit of no project takes every cure of its kind. */
export const curesLimit = (cure: CureLimit, limit: CureLimit): boolean =>
  cure.kind === limit.kind && (cure.project === null || limit.project === null || cure.project === limit.project)

/** `<limit>[:<project>]` as `--cures` takes it; null: not one. */
export function parseCure(text: string): CureLimit | null {
  const [kind = '', named, ...more] = text.trim().split(':')
  const project = named?.trim()
  if (!isCureLimit(kind) || project === '' || more.length > 0) return null
  return { kind, project: project ?? null }
}

export const CureText = z
  .string()
  .trim()
  .max(200)
  .refine((text) => parseCure(text) !== null, `<limit>[:<project>], the limit one of ${CURE_LIMITS.join(', ')}`)

export const IssueCureBody = z.strictObject({ limit: CureText }).meta({ id: 'IssueCureBody' })
export type IssueCureBody = z.infer<typeof IssueCureBody>
