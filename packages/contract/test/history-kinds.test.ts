import { Glob } from 'bun'
import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { HISTORY_QUEUE_KINDS, QUEUE_REASONS } from '../src/capacity.ts'

const ROOT = join(import.meta.dir, '../../..')

/** A file that handles queue kinds says one of these; elsewhere `spec` is an artifact and `cap` a limit. */
const HANDLES_QUEUE_KINDS =
  /\b(QUEUE_REASONS|QueueKind|queueKind|QueueReasons?|ReasonKind|HOLD_KINDS|HoldKind|PulseHold|queue_intervals)\b|queue\??\.kind/

const KINDS = HISTORY_QUEUE_KINDS.join('|')
/** A history kind as a value, or as the key of a table over kinds (its value a word or a row). */
const NAMES_ONE = new RegExp(`(['"])(${KINDS})\\1|^\\s*(${KINDS}):\\s*(['"{]|row\\()`)
/** A line that lists artifact kinds, where `spec` is the document. */
const ARTIFACT_KINDS = /'concept'/

/** The history readers: each file and how many of its lines name a history kind. A new line elsewhere is a live use. */
const READERS: Record<string, number> = {
  // the screens' word for a stored kind
  'apps/console/src/lib/work.ts': 2,
  // folds stored `queue_intervals`
  'apps/server/src/read/queue-time.ts': 1,
  // the list itself and what each meant
  'packages/contract/src/capacity.ts': 3,
  // the reason table's rows, marked history
  'packages/contract/src/reasons.ts': 4,
  // the class of a stored reason
  'packages/contract/src/roadmap.ts': 2,
}

describe('the history queue kinds', () => {
  test('are no live queue reason', () => {
    expect(QUEUE_REASONS.filter((kind) => (HISTORY_QUEUE_KINDS as readonly string[]).includes(kind))).toEqual([])
  })

  test('are named by no code but the history readers', async () => {
    const found: Record<string, number> = {}
    for (const pattern of ['apps/*/src/**/*.{ts,tsx}', 'packages/*/src/**/*.ts', 'scripts/*.ts']) {
      for await (const path of new Glob(pattern).scan({ cwd: ROOT })) {
        const text = await Bun.file(join(ROOT, path)).text()
        if (!HANDLES_QUEUE_KINDS.test(text)) continue
        const lines = text.split('\n').filter((line) => NAMES_ONE.test(line) && !ARTIFACT_KINDS.test(line)).length
        if (lines > 0) found[path] = lines
      }
    }
    expect(found).toEqual(READERS)
  })
})
