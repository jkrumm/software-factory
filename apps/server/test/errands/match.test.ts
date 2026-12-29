import { dayWords } from '@software-factory/contract'
import { expect, test } from 'bun:test'
import {
  alertThingOf,
  anyRepoKeyOf,
  thingNotice,
  matchKeyOf,
  normalizeAsk,
  normalizeCommand,
  groupKeyOf,
  type NeedFacts,
  refuseRecentlyDone,
  sameNeed,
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

const fact = (f: Partial<NeedFacts> & { summary: string }): NeedFacts => ({
  detail: null,
  command: null,
  check: null,
  need: null,
  key: null,
  ...f,
})

test('the three pairs of 2026-12-19 are one need each, and a different need is not folded into them', () => {
  const bunAsk = fact({
    summary: 'Mini: bun und externe Platte: bitte erlauben',
    detail:
      'Am Bildschirm des Mini fragt macOS, ob "bun" auf Dateien auf einem Wechseldatenträger zugreifen darf. Grund: das Bun-Upgrade hat die Freigabe verworfen (docs/external-ssd.md).',
    check: "tail -40 ~/Library/Logs/devhost-health.log | grep -q 'external volume present'",
    need: 'hands',
    key: 'bun15-removable-volumes',
  })
  const bunAgent = fact({
    summary: "Click Allow on bun's Removable Volumes prompt on the mini's screen (dotfiles Issue 8468).",
    command: '/opt/homebrew/Cellar/bun/1.5.0/bin/bun -e \'require("fs").readFileSync("/Volumes/EXT/.volume-gate")\'',
    check: "grep 'disk ok' ~/Library/Logs/devhost-health.log | tail -n 1 | grep -q 'external volume present'",
    need: 'hands',
  })
  expect(sameNeed(bunAsk, bunAgent)).toBe(true)
  expect(sameNeed(bunAgent, bunAsk)).toBe(true)

  const drawRequest = fact({
    summary: 'Draw: bucket key (2 min, MacBook, Touch ID).',
    detail:
      'The command creates the key basalt-ui-draw-prod and prints key id and secret once: save both in the item basalt-ui-draw of the vault vps as B2_KEY_ID and B2_APP_KEY. Locked to the folder draw/prod/.',
    command:
      'b2 key create --bucket "$(op read \'op://common/backblaze-s3/BUCKET\')" --name-prefix draw/prod/ basalt-ui-draw-prod listBuckets',
    need: 'secret',
    key: 'draw-bucket-key',
  })
  const drawErrand = fact({
    summary: 'Create a Backblaze key for Draw and save it to 1Password',
    detail:
      'In the Backblaze console create an application key named basalt-ui-draw-prod on the one existing bucket (op://vps/basalt-ui-draw/B2_BUCKET), with name prefix draw/prod/. Put the key id into op://vps/basalt-ui-draw/B2_KEY_ID and the key into B2_APP_KEY.',
    check: 'secrets-run read op://vps/basalt-ui-draw/B2_APP_KEY prints a value',
    need: 'secret',
  })
  expect(sameNeed(drawRequest, drawErrand)).toBe(true)

  // not folded: another need, another command, another key, another need class
  expect(sameNeed(bunAsk, drawErrand)).toBe(false)
  expect(sameNeed(bunAsk, { ...bunAgent, command: 'launchctl kickstart gui/501/other' })).toBe(true) // the ask has no command to differ from
  expect(sameNeed({ ...bunAsk, command: 'make a' }, { ...bunAgent, command: 'make b' })).toBe(false)
  expect(sameNeed(bunAsk, { ...bunAgent, key: 'another-step' })).toBe(false)
  expect(sameNeed(bunAsk, { ...bunAgent, need: 'secret' })).toBe(false)
  // one shared reference is not enough
  expect(sameNeed(fact({ summary: 'Rotate ~/Library/Logs/devhost-health.log' }), bunAgent)).toBe(false)
})

test('the refusal of a recently done need says when, by whom and how to raise it anyway', () => {
  const said = refuseRecentlyDone({
    id: 'errand_1',
    doneAt: new Date('2026-12-19T12:40:31Z'),
    closedBy: 'owner',
    doneNote: 'answered on the MacBook\n{ "accountId": "x" }',
  })
  expect(said).toContain(`errand_1, done on ${dayWords('2026-12-19')}, 12:40 by owner: "answered on the MacBook"`)
  expect(said).not.toContain('accountId')
  expect(said).toContain('--need-key')
})

test('a thing is <kind>:<id>, stored lowercase; an unknown kind is taken with a notice, another form refused', () => {
  const raw = { summary: 's', need: 'hands', host: 'portal', tried: 't' }
  expect(readErrand({ ...raw, thing: 'Device:Router-1' })).toMatchObject({
    ok: true,
    value: { thing: 'device:router-1' },
  })
  for (const thing of ['router-1', 'device:', 'device:a b', `device:${'a'.repeat(121)}`]) {
    const refused = readErrand({ ...raw, thing })
    expect(refused).toMatchObject({ ok: false })
    expect(JSON.stringify(refused)).toContain('<kind>:<id>')
  }
  expect(thingNotice('device:router-1')).toBeNull()
  expect(thingNotice('boat:one')).toContain('stored as given')
})

test('an alert subject becomes an id, and two long ones stay two', () => {
  expect(alertThingOf('Lamp Monitor [zimmer]')).toBe('alert:lamp-monitor-zimmer')
  expect(alertThingOf('  [] ')).toBeNull()
  const long = (end: string) => alertThingOf(`${'a'.repeat(150)}${end}`)
  expect(long('x')).toHaveLength('alert:'.length + 120)
  expect(long('x')).not.toBe(long('y'))
})
