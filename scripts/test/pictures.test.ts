import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inlined } from '../../docs/guide/.vitepress/pictures.ts'
import { markerProblems, marksOf, siteCss, sourceProblems, targetProblems } from '../pictures.ts'

const read = (name: string): string =>
  readFileSync(join(import.meta.dir, '..', '..', 'docs', 'pictures', `${name}.svg`), 'utf8')
const states = read('states')
const limits = read('limits')
const loops = read('loops')

describe('the marked labels of the pictures', () => {
  test('the sources hold what the contract lists', () => {
    for (const [name, source] of [
      ['states', states],
      ['limits', limits],
      ['loops', loops],
    ] as const) {
      expect(markerProblems(name, source)).toEqual([])
      expect(sourceProblems(name, source)).toEqual([])
    }
  })

  test('reads a marker, its text and its band', () => {
    expect(marksOf('<g data-band="ask"><text data-loop="triage" x="1">triage</text></g>')).toEqual([
      { marker: 'data-loop', value: 'triage', text: 'triage', band: 'ask' },
    ])
  })

  test('fails on a marked state the contract lacks', () => {
    const bad = states.replace('data-state="queued"', 'data-state="paused"')
    const problems = markerProblems('states', bad)
    expect(problems).toContain('states.svg marks data-state "paused", which is no state of the contract')
    expect(problems).toContain('states.svg leaves out data-state "queued"')
  })

  test('fails on a marked loop, outcome and reason the contract lacks', () => {
    expect(markerProblems('loops', loops.replace('data-loop="triage"', 'data-loop="queue"'))).toContain(
      'loops.svg marks data-loop "queue", which is no loop of the contract',
    )
    expect(markerProblems('states', states.replace('data-outcome="healed"', 'data-outcome="abandoned"'))).toContain(
      'states.svg marks data-outcome "abandoned", which is no outcome of the contract',
    )
    expect(markerProblems('limits', limits.replace('data-reason="tests"', 'data-reason="queue"'))).toContain(
      'limits.svg marks data-reason "queue", which is no queue reason of the contract',
    )
  })

  test('fails on a label that is not the words a screen shows', () => {
    expect(markerProblems('limits', limits.replace('>a stopped line<', '>stopped<'))).toContain(
      'limits.svg labels data-reason "line" "stopped", not "a stopped line"',
    )
    expect(markerProblems('states', states.replace('>Proving<', '>Verifying<'))).toContain(
      'states.svg labels count "checking" "Verifying", not "proving"',
    )
  })

  test('fails on a part a picture leaves out', () => {
    const without = loops.replace(/\s*<text class="name" data-loop="reaper"[^>]*>reaper<\/text>/, '')
    expect(markerProblems('loops', without)).toContain('loops.svg leaves out data-loop "reaper"')
  })

  test('puts a loop in the Ask band exactly when it asks a workflow', () => {
    expect(markerProblems('loops', loops.replace('<g data-band="ask">', '<g data-band="drive">'))).toContainEqual(
      expect.stringContaining('draws loop "triage" in the band "drive", but it asks an agw workflow'),
    )
  })

  test('holds the admission rules in the order admission checks them', () => {
    const swapped = limits
      .replace('data-reason="load"', 'data-reason="TMP"')
      .replace('data-reason="memory"', 'data-reason="load"')
      .replace('data-reason="TMP"', 'data-reason="memory"')
    expect(markerProblems('limits', swapped)).toContainEqual(expect.stringContaining('draws the admission rules as'))
  })

  test('holds the queue chain in the order the queue looks at it', () => {
    const swapped = limits
      .replace('data-reason="chain"', 'data-reason="TMP"')
      .replace('data-reason="date"', 'data-reason="chain"')
      .replace('data-reason="TMP"', 'data-reason="date"')
    expect(markerProblems('limits', swapped)).toContainEqual(expect.stringContaining('draws the queue chain as'))
  })

  test('names a part that is no loop by a file that holds it', () => {
    expect(markerProblems('loops', loops.replace('>drill<', '>drilling<'))).toContainEqual(
      expect.stringContaining('labels "drilling", which Makefile does not hold'),
    )
    expect(markerProblems('loops', loops.replace('data-in="Makefile"', 'data-in="Nothing"'))).toContainEqual(
      expect.stringContaining('names the file Nothing'),
    )
  })

  test('refuses a marker it does not know', () => {
    expect(markerProblems('states', states.replace('data-state="closed"', 'data-stage="closed"'))).toContainEqual(
      expect.stringContaining('uses the attribute data-stage'),
    )
  })
})

describe('a picture on the site', () => {
  const page = (name: string): string | null =>
    name === 'states' ? '# The states\n\n## Waiting\n\n## Merge, deploy, verify\n' : null

  test('a box leads to a page or to a section the page has', () => {
    const source =
      '<a data-to="states"></a><a data-to="states#waiting"></a><a data-to="states#merge-deploy-verify"></a>'
    expect(targetProblems('x', source, page)).toEqual([])
    expect(targetProblems('x', '<a data-to="states#gone"></a>', page)[0]).toContain('no such section')
    expect(targetProblems('x', '<a data-to="gone"></a>', page)[0]).toContain('does not exist')
  })

  test('the inlined source links its boxes and keeps its ids apart from the other pictures of the page', () => {
    const svg = inlined('states', states)
    expect(svg).toContain('<a href="/states#waiting">')
    expect(svg).toContain('id="states-flow-head"')
    expect(svg).toContain('url(#states-flow-head)')
    expect(svg).toContain('aria-labelledby="states-t states-d"')
    expect(svg).toContain('role="group"')
    expect(svg).not.toContain('data-to=')
  })

  test('the site styles it by the token variables, never a value', () => {
    expect(siteCss()).toContain('.sf-picture .title {\n  font-size: var(--basalt-text-md);')
    expect(siteCss()).not.toMatch(/#[0-9a-f]{6}/)
  })
})
