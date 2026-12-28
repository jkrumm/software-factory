import { describe, expect, test } from 'bun:test'
import { machineWords, plainAct, plainText, portalPlace, wordsNotice } from '@software-factory/contract'

const BUILD =
  "Build d7486a0 of WalkingPad is not installed in your MacBook's ~/Applications, connected to the host or relaunched by this Errand"

describe('machine words', () => {
  test('a hash, a path, a flag, a check output, an id and the word Errand are named', () => {
    expect(machineWords(BUILD)).toEqual(['a commit hash', 'a path', 'the word "Errand"'])
    expect(machineWords('CGSSessionScreenIsLocked=Yes')).toEqual(['a setting or a check output'])
    expect(machineWords('Run it with --force, see errand_0199')).toEqual(['a flag', 'a stored id'])
  })

  test('plain words, a web address and a name in backticks are none', () => {
    expect(machineWords('Press Reset for both accounts, 2 of 3 days are left and/or gone.')).toEqual([])
    expect(machineWords('Open https://example.com/a/b and copy `~/.ssh/key` there.')).toEqual([])
  })

  test('a slash command he types is no path, a folder is', () => {
    expect(machineWords('Type /login and pick the account.')).toEqual([])
    expect(machineWords('Look in /usr/local and ~/Applications.')).toEqual(['a path'])
    expect(machineWords('Put the app in /Applications.')).toEqual(['a path'])
    expect(machineWords('Type /usr/local/bin into the field.')).toEqual(['a path'])
  })

  test('the act loses a build hash with its label, and no empty bracket stays', () => {
    expect(plainAct('Install WalkingPad.app (build d7486a0) from mini into Applications', 'walkingpad-mac')).toBe(
      'Install WalkingPad.app from mini into Applications',
    )
  })

  test('a text keeps its plain sentences, and nothing where it has none', () => {
    expect(plainText('The app stays old. The check prints CGSSessionScreenIsLocked=Yes.')).toBe('The app stays old.')
    expect(plainText('CGSSessionScreenIsLocked=Yes')).toBeNull()
    expect(plainText(null)).toBeNull()
  })

  test('the act keeps the product and the act and leaves the rest out', () => {
    expect(plainAct(BUILD, 'WalkingPad')).toBe(
      "Build of WalkingPad is not installed in your MacBook's Applications, connected to the host or relaunched by this request",
    )
    expect(plainAct('d7486a0', 'WalkingPad')).toBe('One step for you in WalkingPad')
  })

  test('the raiser is told, never refused, about the act and "if you leave it"', () => {
    expect(wordsNotice({ act: 'Switch off the old account', ifLeft: 'It still reads every password.' })).toBeUndefined()
    expect(wordsNotice({ act: BUILD })).toContain('a commit hash')
    expect(wordsNotice({ act: 'Plug it in', ifLeft: 'ok=0 stays' })).toContain('what he loses')
  })
})

test('a web portal is named by its address, else by the name the words give', () => {
  expect(portalPlace(['Open https://example.com/settings.'])).toBe('At example.com')
  expect(portalPlace(['On GitHub create a token', 'Save it in Cloudflare'])).toBe('In GitHub')
  expect(portalPlace(['Press Approve'])).toBe('In a web portal')
})
