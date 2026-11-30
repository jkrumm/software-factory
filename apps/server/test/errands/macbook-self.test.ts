import { describe, expect, test } from 'bun:test'
import { type MacbookSelfInput, refuseMacbookSelf } from '../../src/domains/errands/macbook-self.ts'
import { macbookFormOf } from '../../src/domains/errands/need.ts'
import { triage } from '../../src/domains/errands/triage.ts'

const asked = (command: string, over: Partial<MacbookSelfInput> = {}): MacbookSelfInput => ({
  summary: 'Get it to the mini',
  detail: null,
  command,
  host: 'macbook',
  ...over,
})

/** Both paths: a lead's raise (with what it tried) and a request (`factory errand request`). */
const both = (input: MacbookSelfInput): (string | null)[] => [
  refuseMacbookSelf({ ...input, tried: 'looked at the repo' }, false),
  refuseMacbookSelf(input, true),
]

// three shapes from the record: an rsync of a folder, a find for a scan by name, a line of version and log reads
const RECORD: readonly { command: string; says: readonly string[] }[] = [
  {
    command: 'rsync -a ~/reports/Offenbach/ mini:inbox/offenbach-docs/',
    says: ['`macbook-file get ~/reports/Offenbach/ ~/inbox/offenbach-docs/`'],
  },
  {
    command:
      "find /Volumes/SSD/Dokumente/Eingang/Scans ~/Downloads -maxdepth 1 -name '*.pdf' -mmin -240 -print -exec scp -q {} mini:inbox/mac-scans/ \\;",
    says: [
      '`macbook-file ls /Volumes/SSD/Dokumente/Eingang/Scans --depth 1 --newer 240`',
      '`macbook-file ls ~/Downloads --depth 1 --newer 240`',
      '`macbook-file get <each file found> ~/inbox/mac-scans/`',
    ],
  },
  {
    command: 'herdr --version; paper --version; tail -80 ~/Library/Logs/herdr-app.log 2>&1',
    says: ['class `collect`', '`tail -n <N> ~/Library/Logs/<LOG>`', '`<TOOL> --version`', 'ask-human.sh help'],
  },
]

describe('what the mini does itself is answered with the way', () => {
  for (const { command, says } of RECORD) {
    test(command, () => {
      for (const refusal of both(asked(command))) {
        expect(refusal).toContain('Nothing was raised')
        for (const part of says) expect(refusal).toContain(part)
      }
    })

    test(`raised once the gate refused: ${command}`, () => {
      for (const answer of [
        'macbook-file: refused: file-ls reason: outside: not below a read root',
        'auto-run refused: notgranted',
        'the gate says it is not a class',
      ]) {
        expect(refuseMacbookSelf({ ...asked(command), tried: answer }, false)).toBeNull()
        expect(refuseMacbookSelf(asked(command, { detail: answer }), true)).toBeNull()
      }
    })
  }

  test('a file from the mini is a put, outside the inbox with the word where it lands', () => {
    expect(refuseMacbookSelf(asked('scp mini:Pictures/export/photos.zip ~/Inbox/mini/photos/'), true)).toContain(
      '`macbook-file put ~/Pictures/export/photos.zip --into photos`',
    )
    const outside = refuseMacbookSelf(asked('scp -q mini:/tmp/a.xlsx ~/reports/'), true)
    expect(outside).toContain('`macbook-file put /tmp/a.xlsx`')
    expect(outside).toContain('a put lands in ~/Inbox/mini')
  })

  test('a get names the folder, since macbook-file copies into one', () => {
    expect(refuseMacbookSelf(asked("scp '/Users/me/Pictures/shot.JPG' mini:Pictures/src.jpg"), true)).toContain(
      '`macbook-file get /Users/me/Pictures/shot.JPG ~/Pictures`',
    )
  })

  test('a repo sync, a proof and a login page written freely name their class', () => {
    const classes = {
      'cd ~/SourceRoot/brain && git pull && make macbook-sync': 'repo-sync',
      'cd ~/SourceRoot/shutterflow; make macbook-proof': 'repo-proof',
      'open https://example.com/device': 'open-login',
    }
    for (const [command, name] of Object.entries(classes))
      for (const refusal of both(asked(command))) expect(refusal).toContain(`class \`${name}\``)
  })

  test('an exact form runs as a request, and a raise of it is told to run it', () => {
    const forms = [
      'ls -la ~/Downloads; paper --version; tail -n 50 ~/Library/Logs/a.log',
      'git -C ~/SourceRoot/dotfiles pull --ff-only && make -C ~/SourceRoot/dotfiles macbook-sync',
      'make -C ~/SourceRoot/shutterflow macbook-proof',
      "open 'https://example.com/a?b=1'",
    ]
    for (const command of forms) {
      expect(refuseMacbookSelf(asked(command), true)).toBeNull()
      expect(refuseMacbookSelf({ ...asked(command), tried: 'nothing' }, false)).toContain('auto-run form')
    }
    expect(macbookFormOf('git -C ~/SourceRoot/a pull --ff-only && make -C ~/SourceRoot/b macbook-sync')).toBeNull()
    expect(macbookFormOf('ls -la ~/../etc')).toBeNull()
    expect(macbookFormOf('sudo --version')).toBeNull()
  })

  test('what is his stays an Errand', () => {
    const his = [
      asked('sudo tail -n 5 /var/log/system.log'),
      asked('ls -la ~/reports', { summary: 'Plug in the scanner and look' }),
      asked('open https://example.com', { summary: 'Sign in to the portal' }),
      asked('ls -la ~/reports', { summary: 'Unlock 1Password first' }),
      asked('rsync -a --delete mini:site/ ~/reports/site/'),
      asked('find ~/Downloads -name x.pdf -delete'),
      asked('rsync -a mini:a.html ~/reports/ && open ~/reports/a.html'),
      asked('paper doctor; echo rc=$?; paper scan status'),
      asked('cat ~/notes.txt > ~/Desktop/copy.txt'),
      asked('scp ~/a.pdf homelab:inbox/'),
      asked('ls -la $(brew --prefix)'),
      asked('ls -la ~/reports', { host: 'iphone' }),
      // the factory runs this one itself
      asked('git -C ~/SourceRoot/brain pull --ff-only'),
    ]
    for (const input of his) expect(both(input)).toEqual([null, null])
  })

  test('the replay reads the same rule', () => {
    const answer = triage(asked('rsync -a ~/reports/ mini:inbox/'), {
      standalone: true,
      stated: null,
      declined: null,
      now: new Date(),
    })
    expect(answer).toMatchObject({ action: 'refuse', rule: 'macbook_self' })
  })
})
