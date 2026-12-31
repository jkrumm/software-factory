// scans: config/thread team
import { describe, expect, test } from 'bun:test'
import { THREAD_COMMENT_RULES, THREAD_MARKS_RULES } from '@software-factory/contract'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  HEADINGS,
  headingsOf,
  NARROWED,
  NOT_BUILT,
  problemsOf,
  sectionOf,
  THREAD_CHARTER_MAX,
  chatCharter,
  chatProblemsOf,
  threadProblemsOf,
  verbsOf,
} from '../../../../scripts/charters.ts'

const ROOT = join(import.meta.dir, '..', '..', '..', '..')
const CHARTER = readFileSync(join(ROOT, 'team', 'queue-manager.md'), 'utf8')

/** The real charter with one line added at the end of a section. */
const withLine = (section: string, line: string): string =>
  CHARTER.replace(`## ${section}\n\n`, `## ${section}\n\n${line}\n`)

/** Runs `bun scripts/charters.ts` on a file named for the member, as make check-quick does. */
function run(member: string, text: string): { code: number; output: string } {
  const dir = mkdtempSync(join(tmpdir(), 'charters-'))
  try {
    const file = join(dir, `${member}.md`)
    writeFileSync(file, text)
    const done = Bun.spawnSync(['bun', join(ROOT, 'scripts', 'charters.ts'), file], { cwd: dir })
    return { code: done.exitCode ?? -1, output: done.stdout.toString() + done.stderr.toString() }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('team/queue-manager.md', () => {
  test('has the eight headings in order and no problem', () => {
    expect(headingsOf(CHARTER)).toEqual([...HEADINGS])
    expect(problemsOf('queue-manager', CHARTER)).toEqual([])
  })

  test('names the end state line the plan row fixes', () => {
    expect(CHARTER).toContain(
      'Queue Manager - stale waits 28 to 3 - oldest: <issue>, <why>, waits on <root> - runs dry first: <product>, <days>',
    )
  })

  test('holds every verb to the row, and a refusal to a route the row shuts', () => {
    const verbs = verbsOf(sectionOf(CHARTER, 'Verbs')).map((verb) => verb.command)
    expect(verbs).toContain('errand done')
    expect(verbs).not.toContain('queue set')
    const refused = verbsOf(sectionOf(CHARTER, 'Refuses')).map((verb) => `${verb.command} ${verb.qualifier}`.trim())
    expect(refused).toContain('queue set')
    expect(refused).toContain('issue note --wake')
  })

  test('exits 0 on the file', () => {
    expect(run('queue-manager', CHARTER)).toEqual({ code: 0, output: 'charters ok: queue-manager.md\n' })
  })
})

describe('team/basalt-maintainer.md', () => {
  const text = readFileSync(join(ROOT, 'team', 'basalt-maintainer.md'), 'utf8')

  test('exits 0 on the file', () => {
    expect(run('basalt-maintainer', text)).toEqual({ code: 0, output: 'charters ok: basalt-maintainer.md\n' })
  })
})

describe('team/throughput-manager.md', () => {
  const text = readFileSync(join(ROOT, 'team', 'throughput-manager.md'), 'utf8')

  test('exits 0 on the file', () => {
    expect(run('throughput-manager', text)).toEqual({ code: 0, output: 'charters ok: throughput-manager.md\n' })
  })
})

describe('scripts/charters.ts on fixtures', () => {
  test('exits 1 on a missing heading', () => {
    const result = run('queue-manager', CHARTER.replace('## Kill rule\n', ''))
    expect(result.code).toBe(1)
    expect(result.output).toContain('headings are')
  })

  test('reports headings out of order', () => {
    const swapped = CHARTER.replace('## Figure', '## TMP')
      .replace('## Mandate', '## Figure')
      .replace('## TMP', '## Mandate')
    expect(problemsOf('queue-manager', swapped).join()).toContain('headings are')
  })

  test('exits 1 on a verb the row refuses', () => {
    const result = run('queue-manager', withLine('Verbs', '- `queue set` — the queue switch.'))
    expect(result.code).toBe(1)
    expect(result.output).toContain('the policy row refuses "queue set"')
  })

  test('exits 1 on a refused verb the row allows', () => {
    const result = run('queue-manager', withLine('Refuses', '- `issue amend` — a refusal the row does not make.'))
    expect(result.code).toBe(1)
    expect(result.output).toContain('the policy row allows "issue amend"')
  })
})

describe('config/thread', () => {
  const text = chatCharter(join(ROOT, 'config', 'thread', 'charter.md'))

  test('each chat charter as a session gets it names only commands its agent may call', () => {
    expect(threadProblemsOf(text)).toEqual([])
    expect(chatProblemsOf(join(ROOT, 'config', 'thread', 'talk.md'))).toEqual([])
    // what a take prints for marks and comments is read by the same agent
    expect(threadProblemsOf([THREAD_MARKS_RULES, THREAD_COMMENT_RULES].join('\n'))).toEqual([])
  })

  test('a planted command the row refuses fails it, with or without the program name', () => {
    for (const span of ['`factory queue prio`', '`queue prio`']) {
      // alone: the charter itself sits a few bytes under its cap
      expect(threadProblemsOf(`${span}\n`)).toEqual(['the policy row refuses "queue prio" to thread'])
    }
    expect(threadProblemsOf(`${text}\n${'x'.repeat(THREAD_CHARTER_MAX)}\n`).join()).toContain('at most')
  })
})

describe('the other rules', () => {
  test('a verb that is no command, and a name that is no member', () => {
    expect(problemsOf('queue-manager', withLine('Verbs', '- `issue frobnicate` — nothing.'))).toEqual([
      'Verbs: "issue frobnicate" is no command of the CLI',
    ])
    expect(problemsOf('nobody', CHARTER)[0]).toContain('is no member')
  })

  test('a qualified refusal needs its NARROWED entry, and the words in policy.ts', () => {
    expect(Object.keys(NARROWED)).toEqual(['issue note --wake', 'issue cancel (unshipped plan row)'])
    expect(problemsOf('queue-manager', withLine('Refuses', '- `issue seat --tier` — nothing.'))).toEqual([
      'Refuses: "issue seat --tier" is not in NARROWED of scripts/charters.ts',
    ])
  })

  test('a verb in both lists is a contradiction', () => {
    const both = withLine('Refuses', '- `issue note` — also refused.')
    expect(problemsOf('queue-manager', both).join()).toContain('allows "issue note"')
  })

  test('the word steward names no member; the plan steward is the loop', () => {
    expect(problemsOf('queue-manager', CHARTER.replace('# Queue Manager', '# Queue Steward'))).toHaveLength(1)
    expect(problemsOf('queue-manager', `${CHARTER}\nThe plan steward loop frees a head.\n`)).toEqual([])
  })

  test('every team verb the charter uses is built', () => {
    expect([...NOT_BUILT]).toEqual([])
  })
})
