import { describe, expect, test } from 'bun:test'
import type { ProjectSetupField } from '@software-factory/contract'
import {
  changeSentence,
  changesOf,
  footWords,
  leaveSentence,
  setupHeadline,
  splitSettings,
  withEdit,
  checkGap,
} from '../src/lib/setup.ts'

const field = (path: string, over: Partial<ProjectSetupField> = {}): ProjectSetupField => ({
  path,
  description: '',
  value: '',
  isDefault: true,
  kind: 'text',
  choices: [],
  unit: null,
  label: path,
  group: 'Repo',
  ...over,
})

describe('splitSettings', () => {
  test('the settings that matter stand open under their names; the rest is folded, the set ones first', () => {
    const fields = [field('name'), field('deploy.hold'), field('lanes', { isDefault: false })]
    const { open, rest } = splitSettings(fields)
    expect(open.map((group) => [group.title, group.settings.map((one) => one.label)])).toEqual([
      ['How it ships', ['Watched for']],
    ])
    expect(rest.map((one) => one.path)).toEqual(['lanes', 'name'])
  })
})

describe('a change', () => {
  const hold = field('deploy.hold', { value: '0m' })
  const label = field('signals.github.label')

  test('typing the file value back is no change', () => {
    const typed = withEdit({}, hold, '10m')
    expect(changesOf([hold], typed)).toEqual([{ field: hold, to: '10m' }])
    expect(changesOf([hold], withEdit(typed, hold, '0m'))).toEqual([])
  })

  test('the sentence names each key with what it was and becomes', () => {
    const changes = changesOf([hold, label], { 'deploy.hold': '10m', 'signals.github.label': 'factory' })
    expect(changeSentence('argo', changes)).toBe(
      'Change project.yaml of argo and land it:\n- deploy.hold: from 0m to 10m\n- signals.github.label: from (unset) to factory',
    )
    expect(footWords(2, 'argo')).toEqual({
      line: 'Two settings change. An agent writes them to argo and lands them.',
      act: 'Change two settings',
    })
    expect(footWords(1, 'argo').act).toBe('Change one setting')
  })

  test('leaving a finding names its exact key', () => {
    expect(leaveSentence('argo', { title: 'Hygiene: 7 packages', key: 'deps:outdated' })).toContain('key deps:outdated')
  })
})

describe('setupHeadline', () => {
  const production = { incidents: [], regressions: [], watching: [], healed: [], monitors: [] }
  const checks = { lastPassAt: '2026-12-29T05:20:00Z', outcome: 'answered' as const, findings: 2, notRun: 0 }

  test('health first, then what waits', () => {
    expect(setupHeadline('Argo', production, checks).text).toBe('Argo is healthy, two findings wait')
    expect(setupHeadline('Argo', production, { ...checks, findings: 0 })).toEqual({
      tone: 'good',
      text: 'Argo is healthy, no findings',
    })
    expect(setupHeadline('Argo', production, { ...checks, lastPassAt: null, findings: 0 }).text).toBe(
      'Argo is healthy, not checked yet',
    )
  })
})

test('an unfinished sweep is never "no findings"', () => {
  const done = { lastPassAt: '2026-11-16T10:00:00Z', outcome: 'answered', findings: 0, notRun: 0 } as const
  expect(checkGap(done)).toBeNull()
  expect(checkGap({ ...done, lastPassAt: null, outcome: null })).toBe('not checked yet')
  expect(checkGap({ ...done, outcome: 'failed' })).toBe('the judgment of the files failed')
  expect(checkGap({ ...done, notRun: 2 })).toBe('two checks did not run')
})

test('an unset red-check watch reads as on, not as off', () => {
  const { open } = splitSettings([field('signals.github.checks', { kind: 'yes_no' })])
  expect(open[0]?.settings[0]?.unset).toBe('Yes, by default')
  // a work repo's checks are not watched
  expect(splitSettings([field('signals.github.checks', { kind: 'yes_no' })], true).open[0]?.settings[0]?.unset).toBe(
    undefined,
  )
})
