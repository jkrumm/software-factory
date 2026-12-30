import { describe, expect, test } from 'bun:test'
import { landFlagRefusal, landProjectsOf } from '../src/lead-requests.ts'

describe('a land request takes its own project by name', () => {
  test('--project with a repo name is a flag of land', () => {
    expect(landFlagRefusal(['--project', 'software-factory'])).toBeNull()
    expect(landFlagRefusal(['--project=mine', '--allow-red'])).toBeNull()
  })

  test('a valueless or malformed --project, and any other flag, is refused', () => {
    expect(landFlagRefusal(['--project'])).toContain('--project has no usable value')
    expect(landFlagRefusal(['--project', '../x'])).toContain('--project has no usable value')
    expect(landFlagRefusal(['status'])).toContain('not status')
    expect(landFlagRefusal(['--log', '/tmp/x'])).toContain('not --log')
  })

  test('landProjectsOf names every project a request asks for, in order', () => {
    expect(landProjectsOf(['--allow-red', '--project', 'a', '--project=b'])).toEqual(['a', 'b'])
    expect(landProjectsOf(['--allow-red'])).toEqual([])
  })
})
