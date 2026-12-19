import { expect, test } from 'bun:test'
import {
  anyRepoKeyOf,
  matchKeyOf,
  normalizeAsk,
  normalizeCommand,
  groupKeyOf,
  stepUrlsOf,
} from '../../src/domains/errands/match.ts'
import { readErrand } from '../../src/domains/errands/errand.ts'

test('a command is the same through whitespace and a trailing separator', () => {
  expect(normalizeCommand('  make   -C ~/x  keys ;\n')).toBe('make -C ~/x keys')
  expect(normalizeCommand('make keys &&')).toBe('make keys')
})

test('the step URLs of a detail: a path or a query, no bare host, no sentence punctuation', () => {
  expect(
    stepUrlsOf('Open https://a.example.com/connect?x=1, then (https://a.example.com/b). Home: https://a.example.com/'),
  ).toEqual(['https://a.example.com/connect?x=1', 'https://a.example.com/b'])
  expect(stepUrlsOf(null)).toEqual([])
  expect(stepUrlsOf('no link here')).toEqual([])
})

test('an ask is the same through case and punctuation', () => {
  expect(normalizeAsk('Reseal the secrets cache!')).toBe(normalizeAsk('  reseal the SECRETS cache '))
  expect(normalizeAsk('Reseal the secrets cache')).not.toBe(normalizeAsk('Reseal the keys cache'))
})

test('the need key wins, then the command, then the ask; a command is repo-free, the rest are the repo own', () => {
  const base = { repo: 'a', needKey: null, command: null, summary: 'Set the contact' }
  expect(matchKeyOf({ ...base, needKey: 'k', command: 'make x' })).toBe('need:a:k')
  expect(matchKeyOf({ ...base, command: 'make  x' })).toBe(matchKeyOf({ ...base, repo: 'b', command: 'make x;' }))
  expect(matchKeyOf(base)).toBe(matchKeyOf({ ...base, summary: 'set the contact.' }))
  expect(matchKeyOf(base)).not.toBe(matchKeyOf({ ...base, repo: 'b' }))
  expect(matchKeyOf({ ...base, summary: '!!!' })).toBeNull()
})

test('a need key a lead states is a short lowercase name, else the Errand is refused with it named', () => {
  const raw = { summary: 's', need: 'hands', host: 'portal', tried: 't' }
  expect(readErrand({ ...raw, needKey: 'census-ua-contact' })).toMatchObject({
    ok: true,
    value: { needKey: 'census-ua-contact' },
  })
  expect(readErrand(raw)).toMatchObject({ ok: true, value: { needKey: null } })
  const refused = readErrand({ ...raw, needKey: 'Census Contact' })
  expect(refused).toMatchObject({ ok: false })
  expect(JSON.stringify(refused)).toContain('needKey')
})

test('a need key and an ask are the same need in any repo; a command key has no repo to drop', () => {
  expect(anyRepoKeyOf('need:vps:reseal-cache')).toBe('need:reseal-cache')
  expect(anyRepoKeyOf('need:vps:a:b')).toBe('need:a:b')
  expect(anyRepoKeyOf(matchKeyOf({ repo: 'a', needKey: null, command: null, summary: 'Set it.' }))).toBe(
    anyRepoKeyOf(matchKeyOf({ repo: 'b', needKey: null, command: null, summary: 'set it' })),
  )
  expect(anyRepoKeyOf('cmd:0123456789abcdef')).toBeNull()
  expect(anyRepoKeyOf(null)).toBeNull()
})

test('an Errand with no match key is grouped by its repo and normalised ask', () => {
  const key = (repo: string | null, summary: string) => groupKeyOf({ matchKey: null, repo, summary })
  expect(key('a', 'Copy the files!')).toBe(key('a', 'copy the files'))
  expect(key('a', 'copy the files')).not.toBe(key(null, 'copy the files'))
  expect(key('a', '!!!')).toBeNull()
  expect(groupKeyOf({ matchKey: 'need:a:k', repo: 'a', summary: 'x' })).toBe('need:a:k')
})
