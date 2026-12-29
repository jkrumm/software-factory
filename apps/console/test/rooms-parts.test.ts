// scans: apps/console/src/components/overview/ apps/console/src/components/capacity/ apps/console/src/components/impact/ apps/console/src/lib/rooms.ts apps/console/src/lib/views.ts apps/console/src/routes/
import { describe, expect, test } from 'bun:test'
import { ROOMS } from '../src/lib/rooms.ts'
import { PLACES } from '../src/lib/views.ts'

/**
 * No room forgets how old a figure is: a component of the Overview or of a room gets its figures sealed (`lib/sealed.ts`)
 * and only the part wrapper opens them. A room's page is held with its route, and a component it draws from elsewhere gets its
 * value inside the wrapper.
 */
const ROUTES = new URL('../src/routes/', import.meta.url).pathname
const DIR = new URL('../src/components/overview/', import.meta.url).pathname
const WRAPPER = 'part.tsx'

const RAW_READ = /from\s*'@\/queries\/(?!now')/

/** What a component may not do: open a reading, read the API, or write a number itself. */
const LAWS: readonly [RegExp, string][] = [
  [/import\s*\{[^}]*\bopen\b[^}]*\}\s*from\s*'[^']*\/sealed(?:\.ts)?'/, 'opens a reading: hand it to Part'],
  [/import\s*\*\s*as\s*\w+\s*from\s*'[^']*\/sealed(?:\.ts)?'/, 'takes the whole of lib/sealed: name what it needs'],
  [
    /from\s*'(?:@\/lib|\.\.\/.*lib)\/(?:api|format)(?:\.ts)?'/,
    'reads the API or formats a number: lib/now.ts does both',
  ],
  [
    /\b(?:useFormat|createFormat|useQuery|useSuspenseQuery|useQueryClient)\b/,
    'reads or formats by itself: take a Reading',
  ],
  [/<\w*(?:Sheet|Dialog|Popover)\b[^>]*\bview=/, 'opens outside the page with a bare value: hand it the Reading'],
  [RAW_READ, 'takes a raw read: add it to queries/now.ts as a Reading'],
]
const breaks = (source: string): string[] => LAWS.flatMap(([law, why]) => (law.test(source) ? [why] : []))

describe('the rooms', () => {
  test('no component draws a figure outside the part wrapper', async () => {
    const files = Array.from(new Bun.Glob('**/*.tsx').scanSync(DIR)).filter((file) => file !== WRAPPER)
    expect(files.length).toBeGreaterThan(5)
    for (const file of files)
      expect({ file, breaks: breaks(await Bun.file(DIR + file).text()) }).toEqual({ file, breaks: [] })
  })

  test('no page of a room reads its figures around the wrapper', async () => {
    for (const { to } of ROOMS) {
      // the first view of a place is its index
      const name = to.slice(1).replaceAll('/', '.')
      const file = `${to === '/' ? 'index' : PLACES.some(({ id }) => id === name) ? `${name}.index` : name}.tsx`
      expect({ file, breaks: breaks(await Bun.file(ROUTES + file).text()) }).toEqual({ file, breaks: [] })
    }
  })

  test('a component a room draws from elsewhere takes no raw read either', async () => {
    const drawn = ['subscriptions.tsx', 'pool-chart.tsx', 'account-detail.tsx'].map((file) => `capacity/${file}`)
    drawn.push(
      ...Array.from(new Bun.Glob('impact/*.tsx').scanSync(new URL('../src/components/', import.meta.url).pathname)),
    )
    for (const file of drawn) {
      const source = await Bun.file(new URL(`../src/components/${file}`, import.meta.url)).text()
      expect({ file, raw: RAW_READ.test(source) }).toEqual({ file, raw: false })
    }
  })

  test('the law sees each way around it', () => {
    for (const source of [
      "import { open } from '@/lib/sealed'",
      "import { type Reading, open as peek } from '@/lib/sealed'",
      "import * as sealed from '../../lib/sealed.ts'",
      "import { fetchNow } from '@/lib/api'",
      "import { format } from '@/lib/format'",
      "import { useFormat } from 'basalt-ui'",
      "import { useMachines } from '@/queries/figures'",
      '<AccountSheet view={view} now={now} />',
    ])
      expect({ source, caught: breaks(source).length > 0 }).toEqual({ source, caught: true })
    expect(
      breaks("import { hhmm, type Reading } from '@/lib/sealed'\nimport { useNowReadings } from '@/queries/now'"),
    ).toEqual([])
  })

  test('every room has a name, a sentence and an address of its own', () => {
    for (const key of ['id', 'name', 'sentence', 'to'] as const)
      expect(new Set(ROOMS.map((room) => room[key])).size).toBe(ROOMS.length)
  })
})
