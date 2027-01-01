import { describe, expect, test } from 'bun:test'
import { plainLine, signalParts, sourceLabel } from '../src/lib/plain.ts'

describe('signalParts', () => {
  test('splits ISO times out and drops env names, issue ids and the machine command', () => {
    const text =
      'lead-539-1 on issue_539 is idle since 2026-11-09T11:30:23.973Z (FACTORY_STEWARD_IDLE_MS). Reproduce: factory issue show issue_539'
    expect(signalParts(text)).toEqual([
      { kind: 'text', text: 'the lead on an Issue is idle since ' },
      { kind: 'time', iso: '2026-11-09T11:30:23.973Z' },
      { kind: 'text', text: '.' },
    ])
  })

  test('reads the title the server wrote digits into', () => {
    expect(signalParts("Self-watch: lead lead- five three nine - one idle past the steward's threshold")).toEqual([
      { kind: 'text', text: "Self-watch: the lead idle past the steward's threshold" },
    ])
  })

  test('removes artifact ids and uuids and collapses whitespace', () => {
    const [part] = signalParts('see artifact_0f8e1c2a-1111-4222-8333-444455556666   now')
    expect(part).toEqual({ kind: 'text', text: 'see now' })
  })

  test('plain text stays one part', () => {
    expect(signalParts('It also needs a last run time.')).toEqual([
      { kind: 'text', text: 'It also needs a last run time.' },
    ])
    expect(signalParts('')).toEqual([])
  })
})

describe('sourceLabel', () => {
  test('says an agent in words', () => {
    expect(sourceLabel('agent:software-factory')).toBe('Agent in software-factory')
    expect(sourceLabel('owner:hermes')).toBe('hermes')
    expect(sourceLabel('github')).toBe('github')
    expect(sourceLabel('feedback:a b:c')).toBe('feedback:a b:c')
    expect(sourceLabel('  ')).toBeNull()
  })
})

describe('plainLine', () => {
  test('a timeline line has no spelled-out lead id and no ISO time', () => {
    const line = plainLine(
      "Self-watch: lead lead- five three nine - one idle since 2026-11-09T11:30:23.973Z past the steward's threshold",
    )
    expect(line).not.toContain('lead lead-')
    expect(line).not.toMatch(/\d{4}-\d\d-\d\dT/)
    expect(line).not.toContain('- one')
    expect(line).toStartWith('Self-watch: the lead idle since ')
  })
})
