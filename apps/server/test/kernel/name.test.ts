import { describe, expect, test } from 'bun:test'
import { givenName, nameFrom } from '../../src/kernel/name.ts'

describe('nameFrom', () => {
  test('keeps a title that already is a name', () => {
    expect(nameFrom('Mail settings save on the phone')).toBe('Mail settings save on the phone')
  })

  test('drops a commit or finder prefix, the repo and a path', () => {
    expect(nameFrom('fix(mail): settings save')).toBe('settings save')
    expect(nameFrom('app: Errand view shows the deadline', 'app')).toBe('Errand view shows the deadline')
    expect(nameFrom('Hygiene: broken links in apps/web/src/settings.tsx')).toBe('broken links in settings.tsx')
    expect(nameFrom('rebase onto origin/master')).toBe('rebase onto origin/master')
  })

  test('takes the first clause of a long title, else whole words', () => {
    expect(nameFrom('Errand view shows the deadline: today it is only on the Issue page and he misses it')).toBe(
      'Errand view shows the deadline',
    )
    const cut = nameFrom('The errand view shows the deadline of every open errand beside the name of its product')
    expect(cut).toBe('The errand view shows the deadline of every open errand')
  })

  test('is at most 60 characters and ends at a word, whatever the title', () => {
    const title = 'word '.repeat(60)
    const name = nameFrom(title)
    expect(name.length).toBeLessThanOrEqual(60)
    expect(title.startsWith(`${name} `)).toBe(true)
    expect(nameFrom('x'.repeat(100))).toHaveLength(60)
  })

  test('drops a version spelled out in words', () => {
    expect(nameFrom('Bump basalt-ui to 3.6.9 (three point six point nine)')).toBe('Bump basalt-ui to 3.6.9')
  })
})

describe('givenName', () => {
  test('stores a good name as it is and says when it changed one', () => {
    expect(givenName('Mail settings save')).toEqual({ name: 'Mail settings save' })
    expect(givenName('fix(mail): Mail settings save').notice).toContain('"Mail settings save"')
    expect(givenName(undefined)).toEqual({ name: null })
    expect(givenName('  ').name).toBeNull()
  })
})
