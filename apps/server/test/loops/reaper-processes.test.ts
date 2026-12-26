import { expect, test } from 'bun:test'
import { parseEtime, parseSessionPs } from '../../src/adapters/planning/reaper-processes.ts'

test.each([
  ['05:09', 309],
  ['01:02:03', 3723],
  ['4-00:00:10', 345_610],
  ['nonsense', null],
])('etime %s', (text, seconds) => expect(parseEtime(text)).toBe(seconds))

test('ps rows keep the pid, parent, age, program and only a lead session from the environment', () => {
  const out = [
    '  412     1 4-01:02:03 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless TERM=x FACTORY_SESSION=lead-12-3 SECRET=hunter2',
    '  413   412       00:09 /usr/bin/ssh FACTORY_SESSION=lead-12-3',
    '  414     1       10:00 /bin/zsh XFACTORY_SESSION=lead-1-1 FACTORY_SESSION=other',
    '  415     1       10:00 /bin/zsh FACTORY_SESSION=lead-7-2x',
    'garbage line',
    '',
  ].join('\n')
  const args = [
    '  412 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless',
    '  413 /usr/bin/ssh',
    '  414 /bin/zsh',
    '  415 /bin/zsh',
  ].join('\n')
  const rows = parseSessionPs(out, args)
  expect(rows).toEqual([
    { pid: 412, ppid: 1, ageS: 349_323, comm: 'Google', session: 'lead-12-3' },
    { pid: 413, ppid: 412, ageS: 9, comm: 'ssh', session: 'lead-12-3' },
    { pid: 414, ppid: 1, ageS: 600, comm: 'zsh', session: null },
    { pid: 415, ppid: 1, ageS: 600, comm: 'zsh', session: null },
  ])
  expect(JSON.stringify(rows)).not.toContain('hunter2')
})

const sessionFor = (args: string, env: string, listed: string = args) =>
  parseSessionPs(`  7     1       00:09 ${args}${env}`, `  7 ${listed}`)[0]?.session

test.each([
  ['a quote in the middle of the arguments', 'grep FACTORY_SESSION=lead-9-1 log.txt', ' HOME=/h', null],
  ['a quote as the last argument, an environment after it', 'pgrep -f FACTORY_SESSION=lead-9-1', ' HOME=/h', null],
  ['a quote as the last argument, no environment', 'pgrep -f FACTORY_SESSION=lead-9-1', '', null],
  [
    'a quote and the real variable',
    'pgrep -f FACTORY_SESSION=lead-9-1',
    ' FACTORY_SESSION=lead-12-3 HOME=/h',
    'lead-12-3',
  ],
])('%s', (_, args, env, session) => expect(sessionFor(args, env)).toBe(session))

test('a pid without its arguments, or a line that does not start with them, has no session', () => {
  expect(sessionFor('/bin/zsh', ' FACTORY_SESSION=lead-1-1', '/bin/bash')).toBeNull()
  expect(sessionFor('/bin/zsh', ' FACTORY_SESSION=lead-1-1', '/bin/zs')).toBeNull()
  expect(parseSessionPs('  7 1 00:09 /bin/zsh FACTORY_SESSION=lead-1-1', '')[0]?.session).toBeNull()
})

const environmentFor = (env: string) => sessionFor('pgrep -f FACTORY_SESSION=lead-9-1', env)

test.each([
  ['a bare quote after the real variable', ' FACTORY_SESSION=lead-12-3 NOTE=" FACTORY_SESSION="', 'lead-12-3'],
  [
    'a quoted full id with no NAME= after it',
    ' FACTORY_SESSION=lead-12-3 NOTE=" FACTORY_SESSION=lead-9-1 "',
    'lead-12-3',
  ],
  ['a second full id after the real variable', ' FACTORY_SESSION=lead-12-3 HOME=/h FACTORY_SESSION=lead-9-1', null],
  ['a second full id before the real variable', ' FACTORY_SESSION=lead-9-1 HOME=/h FACTORY_SESSION=lead-12-3', null],
  ['the same full id twice', ' FACTORY_SESSION=lead-12-3 HOME=/h FACTORY_SESSION=lead-12-3', 'lead-12-3'],
  [
    'a team member after a quoted lead id',
    ' FACTORY_SESSION=lead-9-1 HOME=/h FACTORY_SESSION=team-queue-manager',
    null,
  ],
  [
    'a team member before a quoted lead id',
    ' FACTORY_SESSION=team-queue-manager HOME=/h FACTORY_SESSION=lead-9-1',
    null,
  ],
  ['a team member alone', ' FACTORY_SESSION=team-queue-manager HOME=/h', null],
  [
    'a bare quote of a team member beside a lead',
    ' FACTORY_SESSION=lead-12-3 NOTE=" FACTORY_SESSION=team-queue-manager "',
    'lead-12-3',
  ],
])('the environment names one lead: %s', (_, env, session) => expect(environmentFor(env)).toBe(session))
