import { describe, expect, test } from 'bun:test'
import { type ShippingInput, shippingOf } from '../src/landing-figures.ts'
import { ProjectFile } from '../src/project-file.ts'

const base: ShippingInput = {
  repo: 'app',
  batch: null,
  cadence: null,
  deployMode: 'make',
  noBatch: null,
  noCadence: null,
  shipped: 30,
  ciMinutes: 30,
  checkMinutes: 1,
  releases: 0,
}
const of = (over: Partial<ShippingInput>) => shippingOf({ ...base, ...over })

describe('how the tests run', () => {
  test('a batch is together', () => {
    const { tests } = of({ batch: { changes: 10, after: '2h' }, ciMinutes: 900 })
    expect(tests.way).toBe('together')
    expect(tests.sentence).toBe('All tests run together: once for 10 changes or after 2 hours at most')
  })

  test('each while CI a change and the check are within 5 minutes', () => {
    expect(of({}).tests).toEqual({
      way: 'each',
      figure: 1,
      sentence: 'All tests run before every change: they take 1 minute',
    })
    expect(of({ ciMinutes: 150, checkMinutes: 5 }).tests.way).toBe('each')
  })

  test('over either limit is open, or stated with the sentence of the file', () => {
    expect(of({ ciMinutes: 360 }).tests).toMatchObject({ way: 'open', figure: 12 })
    const stated = of({ checkMinutes: 8, noBatch: 'its deploy is its only real test.' }).tests
    expect(stated.way).toBe('stated')
    expect(stated.sentence).toEndWith('they take 8 minutes: its deploy is its only real test.')
  })

  test('the sentence names the larger figure: CI minutes a change, or the check', () => {
    expect(of({ ciMinutes: 3483 }).tests.sentence).toBe(
      'All tests run before every change and cost 116.1 minutes of CI a change: nothing says why not in batches',
    )
    expect(of({ ciMinutes: 90, checkMinutes: 1 }).tests.sentence).toBe(
      'All tests run before every change: they cost 3 minutes of CI a change',
    )
    expect(of({ checkMinutes: 8 }).tests.sentence).toBe(
      'All tests run before every change and take 8 minutes: nothing says why not in batches',
    )
  })

  test('under five changes there is too little to judge, and with no run nothing to time', () => {
    expect(of({ shipped: 4, ciMinutes: 900 }).tests).toMatchObject({ way: 'each' })
    expect(of({ shipped: 4 }).tests.sentence).toContain('4 changes in seven days is too few to judge')
    expect(of({ shipped: 0, ciMinutes: 0, checkMinutes: null }).tests).toMatchObject({ way: 'each', figure: null })
    expect(of({ ciMinutes: 0, checkMinutes: null }).tests.sentence).toContain('no run of them is recorded')
  })
})

describe('how releases leave', () => {
  test('a cadence is together, no deploy is none', () => {
    expect(of({ cadence: '1h' }).releases).toMatchObject({
      way: 'together',
      sentence: 'Releases leave together, every 1 hour',
    })
    expect(of({ deployMode: 'none' }).releases.way).toBe('none')
  })

  test('each up to 20 shipped, then open or stated', () => {
    expect(of({ shipped: 20 }).releases).toMatchObject({ way: 'each', figure: 20 })
    expect(of({ shipped: 21 }).releases.way).toBe('open')
    const stated = of({ shipped: 21, noCadence: 'every push is a release.' }).releases
    expect(stated.way).toBe('stated')
    expect(stated.sentence).toEndWith('21 changes shipped in seven days: every push is a release.')
  })
})

describe('releases against the changes shipped', () => {
  test('no deploy: nothing released without a release, else its own workflow within or over the limit', () => {
    expect(of({ deployMode: 'none' }).releases.sentence).toBe('Nothing is released: the project has no deploy')
    expect(of({ deployMode: 'none', releases: 20 }).releases).toEqual({
      way: 'each',
      figure: 20,
      sentence: 'Its own workflow releases it: 20 releases in seven days',
    })
    expect(of({ deployMode: 'none', releases: 34 }).releases).toEqual({
      way: 'open',
      figure: 34,
      sentence: 'Its own workflow releases it, with 34 releases in seven days: nothing says why not on a timer',
    })
    const stated = of({ deployMode: 'none', releases: 34, noCadence: 'each is a version.' }).releases
    expect(stated.way).toBe('stated')
    expect(stated.sentence).toEndWith('34 releases in seven days: each is a version.')
  })

  test('a deploy with far fewer releases than changes says so and is judged on the releases', () => {
    expect(of({ shipped: 212, releases: 11 }).releases).toEqual({
      way: 'each',
      figure: 11,
      sentence: '11 releases recorded for 212 changes shipped in seven days',
    })
    expect(of({ shipped: 212, releases: 25 }).releases).toMatchObject({ way: 'open', figure: 25 })
  })

  test('releases that bear the changes out, or none recorded, keep the sentence of each', () => {
    const each = 'Every change is released by itself: 20 changes shipped in seven days'
    expect(of({ shipped: 20, releases: 16 }).releases.sentence).toBe(each)
    expect(of({ shipped: 20, releases: 0 }).releases.sentence).toBe(each)
    expect(of({ shipped: 20, releases: 15 }).releases.sentence).toBe(
      '15 releases recorded for 20 changes shipped in seven days',
    )
  })
})

describe('the shipping block of project.yaml', () => {
  const parse = (over: object) => ProjectFile.safeParse({ apiVersion: 'factory/v2', name: 'app', ...over })

  test('no default: the key is there only when the file names it', () => {
    expect(parse({}).data).not.toHaveProperty('shipping')
    expect(parse({ shipping: { noBatch: 'Its suite is the deploy.' } }).success).toBe(true)
    expect(parse({ shipping: { noBatch: 'x'.repeat(201) } }).success).toBe(false)
  })

  test('a reason beside what it explains the lack of is refused', () => {
    const batch = parse({ batch: {}, shipping: { noBatch: 'Why.' } })
    expect(batch.error?.issues.map((issue) => issue.path)).toEqual([['shipping', 'noBatch']])
    const cadence = parse({ deploy: { mode: 'make', cadence: '2h' }, shipping: { noCadence: 'Why.' } })
    expect(cadence.error?.issues.map((issue) => issue.path)).toEqual([['shipping', 'noCadence']])
  })
})
