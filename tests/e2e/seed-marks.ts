import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import type { SQL } from 'bun'
import { admitted, tick } from '../scenarios/flow.ts'
import type { Lab } from '../scenarios/planning/lab.ts'

/** A repo of its own: a project takes one lead at a time, and the marks Issue has one. */
export const MARK_REPOS = ['ivory']

export interface SeededMarks {
  repo: string
  /** the number of the Issue the three marks were filed as; its lead runs attempt 1 */
  issue: number
  /** both crops stand */
  applied: string
  kept: string
  /** its crop failed */
  open: string
}

export const COMMENTS = {
  applied: 'Too small',
  kept: 'This page needs a comparison table of the two plans, which it does not have yet',
  open: 'The button says Submit, call it what it does',
}

export function chunk(type: string, data: Uint8Array): Buffer {
  const body = Buffer.concat([Buffer.from(type), data])
  const out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(Bun.hash.crc32(body), body.length + 4)
  return out
}

/** A grey PNG of an element's size, standing in for what the headless browser takes. */
function png(width: number, height: number, grey: number): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8 // bit depth; colour type 0 is greyscale
  const row = Buffer.alloc(width + 1, grey)
  row[0] = 0 // filter: none
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk('IEND', new Uint8Array()),
  ])
}

/**
 * Three marks sent from a page as the toolbar sends them, through the Console's `/marks`, which files them as one Issue
 * with a running lead. Their crops are written as the mark-crops pass would; the tests answer them.
 */
export async function seedMarks(lab: Lab, consoleUrl: string, sql: SQL, dataDir: string): Promise<SeededMarks> {
  const [repo = 'ivory'] = MARK_REPOS
  const post = async <T>(path: string, body: unknown): Promise<T> => {
    const response = await fetch(`${consoleUrl}/marks/r/${repo}/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!response.ok) throw new Error(`marks ${path} answered ${response.status}: ${await response.text()}`)
    return (await response.json()) as T
  }
  // a short first comment on a short path: the Issue's title is made of them, and Work does not keep a long one on one line
  const url = 'https://app.example.test/p'
  const session = await post<{ id: string }>('sessions', { url })
  const add = async (comment: string, element: string, elementPath: string) =>
    (
      await post<{ id: string }>(`sessions/${session.id}/annotations`, {
        comment,
        element,
        elementPath,
        reactComponents: '<App> <Pricing> <PlanCard>',
        timestamp: Date.now(),
        url,
      })
    ).id
  const applied = await add(COMMENTS.applied, 'span "9 EUR"', 'main > section > span.price')
  const kept = await add(COMMENTS.kept, 'h1 "Pricing"', 'main > h1')
  const open = await add(COMMENTS.open, 'button "Submit"', 'main > form > button')
  const sent = await post<{ issue: number | null }>('submit', { url, viewport: { width: 1800, height: 1200, dpr: 2 } })
  if (sent.issue === null) throw new Error('the seeded marks were not filed as an Issue')
  await admitted(lab, `issue_${sent.issue}`)
  await tick(lab)

  const before = join(dataDir, 'mark-before.png')
  const after = join(dataDir, 'mark-after.png')
  await Bun.write(before, png(360, 140, 0xb0))
  await Bun.write(after, png(360, 180, 0x80))
  const n = (id: string) => Number(id.replace('mark_', ''))
  await sql`
    UPDATE factory.marks SET crop_before = ${before}, crop_after = ${after}, crop_before_tries = 3
    WHERE n IN (${n(applied)}, ${n(kept)})`
  await sql`
    UPDATE factory.marks SET crop_before = 'crop failed: the page did not load', crop_before_tries = 3
    WHERE n = ${n(open)}`
  return { repo, issue: sent.issue, applied, kept, open }
}
