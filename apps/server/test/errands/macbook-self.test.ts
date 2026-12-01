import { describe, expect, test } from 'bun:test'
import { type MacbookSelfInput, refuseMacbookSelf } from '../../src/domains/errands/macbook-self.ts'
import { triage } from '../../src/domains/errands/triage.ts'

const asked = (command: string, over: Partial<MacbookSelfInput> = {}): MacbookSelfInput => ({
  summary: 'Get it to the mini',
  detail: null,
  command,
  host: 'macbook',
  ...over,
})

/** Both paths: a lead's raise (with what it tried) and a request (`factory errand request`). */
const both = (input: MacbookSelfInput, alias: string | null = 'laptop'): (string | null)[] => [
  refuseMacbookSelf({ ...input, tried: 'looked at the repo' }, false, alias),
  refuseMacbookSelf(input, true, alias),
]

describe('a MacBook command that needs no human is the mini\u2019s own work', () => {
  test.each([
    'ls ~/reports',
    'defaults read com.apple.dock',
    'brew list',
    'git pull',
    'cd ~/SourceRoot/brain && git pull && make macbook-sync',
    'rsync -a ~/reports/ mini:inbox/',
    'find ~/Downloads -name x.pdf -delete',
    'herdr --version; tail -80 ~/Library/Logs/herdr-app.log 2>&1',
    "open 'https://example.com/a?b=1'",
    'pbcopy < ~/Inbox/mini/message.txt',
  ])('%s', (command) => {
    for (const host of ['macbook', 'any', null] as const)
      for (const refusal of both(asked(command, { host }))) {
        expect(refusal).toContain("`ssh laptop '<cmd>'`")
        expect(refusal).toContain('Nothing was raised')
      }
  })

  test('the same word mid-sentence is the lead\u2019s own', () => {
    expect(
      refuseMacbookSelf(asked('ls ~/reports', { summary: 'List them to confirm the copy' }), true, 'laptop'),
    ).not.toBeNull()
  })

  test.each([
    ['a sudo step', asked('sudo tail -n 5 /var/log/system.log')],
    ['1Password', asked('op item get x', { summary: 'Read the item' })],
    ['Touch ID', asked('ls ~/reports', { summary: 'Confirm with Touch ID' })],
    ['a password', asked('security find-generic-password -s x')],
    ['a cable', asked('ls ~/reports', { summary: 'Plug in the scanner and look' })],
    ['a sign-in', asked('open https://example.com', { summary: 'Sign in to the portal' })],
    ['a prompt', asked('ls ~/reports', { summary: 'Press Allow in the permission prompt' })],
    ['a privacy pane', asked('ls ~/reports', { summary: 'Turn on Full Disk Access for the terminal' })],
    ['a dialog the command raises', asked('bash consent.sh grant file-roots --dialog')],
    ['his yes', asked('rm -rf ~/old-reports')],
    [
      'his yes in words',
      asked('rm -r ~/Pictures/old-export', { summary: "Needs the owner's yes: delete the old export" }),
    ],
    ['a decision', asked('rm ~/old.zip', { detail: 'Decide whether the archive goes.' })],
    ['a restart of the MacBook', asked('osascript -e x', { summary: 'Restart the MacBook' })],
    ['an ask the summary opens with', asked('brew uninstall --cask old-app', { summary: 'Confirm the uninstall' })],
    ['a gate release', asked('python3 gate.py release abc123')],
    ['another host', asked('ls ~/reports', { host: 'iphone' })],
    // the factory runs this one itself
    ['a fixed verb', asked('git -C ~/SourceRoot/brain pull --ff-only')],
  ])('%s stays an Errand', (_name, input) => {
    expect(both(input)).toEqual([null, null])
  })

  test('an answer that shows ssh could not do it keeps the Errand', () => {
    for (const answer of [
      'ls: ~/Documents: Operation not permitted',
      'macbook-file: refused: file-ls reason: outside: not below a read root',
      'auto-run refused: notgranted',
    ]) {
      expect(refuseMacbookSelf({ ...asked('ls ~/Documents'), tried: answer }, false, 'laptop')).toBeNull()
      expect(refuseMacbookSelf(asked('ls ~/Documents', { detail: answer }), true, 'laptop')).toBeNull()
    }
  })

  test('a host with no MacBook alias refuses nothing', () => {
    expect(both(asked('brew list'), null)).toEqual([null, null])
  })

  test('the replay reads the same rule', () => {
    const answer = triage(asked('brew list'), {
      standalone: true,
      stated: null,
      declined: null,
      now: new Date(),
      macbook: 'laptop',
    })
    expect(answer).toMatchObject({ action: 'refuse', rule: 'macbook_self' })
  })
})
