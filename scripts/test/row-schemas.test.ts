// scans: apps/server/src scripts/row-schemas.ts
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { checkRowSchemas } from '../row-schemas.ts'

let root: string

const FILES: Record<string, string> = {
  'shapes.ts': `import { z } from 'zod'
export const parseRow = (raw: unknown) => z.object({ id: z.string() }).parse(raw)
`,
  'bad.ts': `import { z } from 'zod'
import { parseRow } from './shapes.ts'
export const a = (rows: unknown[]) => rows.map((raw) => z.object({ id: z.string() }).parse(raw))
export const b = (rows: unknown[]) => {
  for (const raw of rows) {
    const row = z
      .strictObject({ id: z.string() })
      .parse(raw)
  }
}
const one = (raw: unknown) => z.looseObject({}).parse(raw)
export const c = (rows: unknown[]) => rows.map(one)
export const d = (rows: unknown[]) => rows.map(parseRow)
const Row = z.object({ id: z.string(), at: z.date() })
export const e = (rows: unknown[]) => rows.map((raw) => Row.pick({ id: true }).parse(raw))
export const f = (rows: unknown[]) => rows.map((raw) => Row.extend({ n: z.number() }).parse(raw))
const lower = z.object({ id: z.string() })
export const g = (rows: unknown[]) => rows.map((raw) => lower.pick({ id: true }).parse(raw))
export const h = (rows: unknown[]) => rows.map((raw) => Row.shape.id.omit({}).parse(raw))
`,
  'good.ts': `import { z } from 'zod'
const Row = z.object({ id: z.string() })
export const kinds = ['a', 'b'].map((kind) => z.object({ kind: z.literal(kind) }))
export const a = (rows: unknown[]) => rows.map((raw) => Row.parse(raw))
export const single = (raw: unknown) => z.object({ n: z.number() }).parse(raw)
`,
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'row-schemas-'))
  for (const [name, source] of Object.entries(FILES)) {
    const path = join(root, 'apps/server/src', name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, source)
  }
})
afterAll(() => rm(root, { recursive: true, force: true }))

test('refuses a schema built once per row, also through a named or imported function', async () => {
  const places = (await checkRowSchemas(root)).map((line) => line.split(': ')[0])
  expect(places).toEqual(
    ['bad.ts:3', 'bad.ts:6', 'bad.ts:11', 'bad.ts:15', 'bad.ts:16', 'bad.ts:18', 'bad.ts:19', 'shapes.ts:2'].map(
      (place) => `apps/server/src/${place}`,
    ),
  )
})

test('the server builds none', async () => {
  expect(await checkRowSchemas(join(import.meta.dir, '../..'))).toEqual([])
})
