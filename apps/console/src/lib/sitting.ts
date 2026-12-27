/**
 * One sitting at the MacBook: the matters of the group `macbook`, one after the other. What it has shown is kept in the
 * tab, so a reload in the middle goes on where it was; leaving forgets it.
 */

import type { Matter } from '@software-factory/contract'
import { persisted } from 'basalt-ui'
import { z } from 'zod'
import { tabStorage } from './tab-storage.ts'

const Step = z.object({
  id: z.string(),
  ids: z.array(z.string()),
  act: z.string(),
  minutes: z.number().nullable(),
  /** the Issues that waited behind it: what it sets going */
  holds: z.array(z.string()),
  /** how it left the page: ended (`done`), handed back or replaced (`gone`), skipped or put off; absent while it comes */
  left: z.enum(['done', 'gone', 'skipped', 'later']).optional(),
})
export type SittingStep = z.infer<typeof Step>

const Sitting = z.object({ startedAt: z.number(), endedAt: z.number().nullable(), steps: z.array(Step) })
export type Sitting = z.infer<typeof Sitting>

export const sitting = persisted<Sitting | null>('console-yours-sitting', {
  version: 1,
  initial: null,
  schema: Sitting.nullable(),
  storage: tabStorage,
})

/** The sitting with every matter of the list it does not hold yet at its end, in the list's order. */
export function withMatters(kept: Sitting | null, matters: readonly Matter[], now: number): Sitting {
  const base = kept ?? { startedAt: now, endedAt: null, steps: [] }
  const known = new Set(base.steps.flatMap((step) => step.ids))
  const fresh = matters
    .filter((matter) => matter.group === 'macbook' && !matter.ids.some((id) => known.has(id)))
    .map(({ id, ids, act, minutes, holds }) => ({ id, ids, act, minutes, holds: holds.issues }))
  return fresh.length === 0 ? base : { ...base, endedAt: null, steps: [...base.steps, ...fresh] }
}

export const leftAs = (kept: Sitting, id: string, left: NonNullable<SittingStep['left']>, now: number): Sitting => {
  const steps = kept.steps.map((step) => (step.id === id ? { ...step, left } : step))
  return { ...kept, steps, endedAt: steps.every((step) => step.left !== undefined) ? now : null }
}

const NUMBERS = [
  'No',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
]
const count = (n: number): string => NUMBERS[n] ?? String(n)
const things = (n: number): string => `${count(n)} ${n === 1 ? 'thing' : 'things'}`
const minutesWords = (n: number): string => `${n} ${n === 1 ? 'minute' : 'minutes'}`

/** "1 of 3, 8 minutes left"; a matter without a time adds none. */
export function progressWords(steps: readonly SittingStep[], current: string): string {
  const at = steps.findIndex((step) => step.id === current) + 1
  const left = steps.filter((step) => step.left === undefined).reduce((sum, step) => sum + (step.minutes ?? 0), 0)
  return `${at} of ${steps.length}${left === 0 ? '' : `, ${minutesWords(left)} left`}`
}

/** "Three things done, 7 minutes. Nothing is left here." */
export function endWords(kept: Sitting, now: number): string {
  const done = kept.steps.filter((step) => step.left === 'done').length
  const open = kept.steps.filter((step) => step.left !== 'done' && step.left !== 'gone').length
  const took = minutesWords(Math.max(1, Math.round(((kept.endedAt ?? now) - kept.startedAt) / 60_000)))
  const head = done === 0 ? 'Nothing done' : `${things(done)} done, ${took}`
  const rest = open === 0 ? 'Nothing is left here.' : `${things(open)} ${open === 1 ? 'is' : 'are'} still on your list.`
  return `${head}. ${rest}`
}

const issueName = (id: string): string => id.replace(/^issue_/, 'Issue ')

/** What a done matter set going, by the Issues that waited behind it. */
export function goingWords(step: Pick<SittingStep, 'holds'>): string | null {
  if (step.holds.length === 0) return null
  const names = step.holds.map(issueName)
  return `${names.join(', ')} ${names.length === 1 ? 'goes' : 'go'} on.`
}
