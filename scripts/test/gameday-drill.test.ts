import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const DRILL = join(import.meta.dir, '..', 'gameday', 'drill.sh')
const SETUP = join(import.meta.dir, '..', 'gameday', 'drill-setup.sh')
const TEMPLATE_MAKEFILE = join(import.meta.dir, '..', 'gameday', 'template', 'Makefile')
const CLI = join(import.meta.dir, '..', '..', 'apps', 'cli', 'bin', 'factory.ts')

const run = async (script: string, env: Record<string, string>) => {
  const proc = Bun.spawn(['bash', script], { env: { ...process.env, ...env }, stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { out, err, code }
}

test('DRY_RUN=1 drill prints the five cases and touches nothing', async () => {
  const home = await mkdtemp(join(tmpdir(), 'drill-home-'))
  try {
    const evidence = join(home, 'evidence')
    const { out, code } = await run(DRILL, {
      DRY_RUN: '1',
      HOME: home,
      GAMEDAY_EVIDENCE: evidence,
      GAMEDAY_REMOTES: join(home, 'remotes'),
      GAMEDAY_SOURCE_ROOT: join(home, 'src'),
    })
    expect(code).toBe(0)
    const lines = out.trim().split('\n')
    expect(lines).toHaveLength(5)
    for (const name of ['killed server', 'hung pass', 'lost program', 'deploy killed half way', 'rollback'])
      expect(lines.some((line) => line.startsWith(`[dry-run] would run ${name}:`))).toBe(true)
    expect(existsSync(evidence)).toBe(false)
    expect(existsSync(join(home, 'remotes'))).toBe(false)
    expect(existsSync(join(home, '.software-factory'))).toBe(false)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('DRY_RUN=1 drill-setup renders the schedule and installs nothing', async () => {
  const home = await mkdtemp(join(tmpdir(), 'drill-home-'))
  try {
    const { out, err, code } = await run(SETUP, { DRY_RUN: '1', HOME: home })
    // a worktree checkout refuses before it renders; the main checkout prints the plist
    if (code === 0) {
      expect(out).toContain('com.jkrumm.software-factory-drill')
      expect(out).toContain(join(home, '.local', 'bin', 'jobrun'))
      expect(out).not.toContain('__')
    } else {
      expect(err).toContain('worktree')
    }
    expect(existsSync(join(home, 'Library'))).toBe(false)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

const gitIn = async (args: string[], cwd?: string): Promise<void> => {
  const proc = Bun.spawn(['git', '-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
    stdout: 'ignore',
    stderr: 'ignore',
  })
  expect(await proc.exited).toBe(0)
}

// A drill home whose factory stub answers the scratch Issue with the card in home/card.json; the drill's lines come back.
const drillWithCard = async (home: string, card: object, makefile = 'deploy:\n\t@true\n'): Promise<string> => {
  const stubs = join(home, 'stubs')
  await mkdir(stubs)
  const stub = async (name: string, body: string): Promise<void> => {
    const path = join(stubs, name)
    await writeFile(path, `#!/usr/bin/env bash\n${body}\n`)
    await chmod(path, 0o755)
  }
  // secrets-run run --env-file=<tpl> -- <cmd>: runs the command after the separator
  await stub('secrets-run', 'until [[ $1 == -- ]]; do shift; done\nshift\nexec "$@"')
  await stub(
    'factory',
    [
      // the real lock verb: the case reads the link it writes, so a change of its format fails here
      `[[ $1 == deploy-lock ]] && exec "${process.execPath}" "${CLI}" "$@"`,
      'case "$1 $2" in',
      '  "issue new") echo \'{"issue":"issue_9001"}\' ;;',
      '  "read issue") cat "$HOME/card.json" ;;',
      '  "health get") echo \'{"version":"abc123def456"}\' ;;',
      "  *) echo '{}' ;;",
      'esac',
    ].join('\n'),
  )
  await stub('curl', 'echo \'{"status":"ok","version":"abc123def456"}\'')
  // the drill's waits return at once, bar the lock poll and the deploy that must still run when it is killed
  await stub('sleep', 'case $1 in 300) exec /bin/sleep 30 ;; 0.5) exec /bin/sleep 0.5 ;; esac')
  await stub('launchctl', 'exit 1')
  await writeFile(join(home, 'card.json'), JSON.stringify(card))

  const remote = join(home, 'remotes', 'factory-gameday.git')
  const src = join(home, 'src', 'factory-gameday')
  await mkdir(join(home, 'remotes'))
  await mkdir(join(home, 'src'))
  await gitIn(['init', '-q', '--bare', remote])
  await gitIn(['init', '-q', '-b', 'master', src])
  await writeFile(join(src, 'Makefile'), makefile)
  await gitIn(['add', 'Makefile'], src)
  await gitIn(['commit', '-q', '-m', 'init'], src)
  await gitIn(['remote', 'add', 'origin', remote], src)
  await gitIn(['push', '-q', 'origin', 'master'], src)
  await writeFile(join(src, '.git', 'factory-gameday'), '')

  const { out } = await run(DRILL, {
    HOME: home,
    PATH: `${stubs}:${process.env.PATH ?? ''}`,
    FACTORY_ROOT: join(home, 'factory'),
    FACTORY_DEPLOY_LOCK_DIR: join(home, 'locks'),
    GAMEDAY_EVIDENCE: join(home, 'evidence'),
    GAMEDAY_REMOTES: join(home, 'remotes'),
    GAMEDAY_SOURCE_ROOT: join(home, 'src'),
    GAMEDAY_WAIT_TICKS: '2',
    LOAD_MAX: '0',
  })
  return out
}

test('a scratch case never admitted (queued, no admitted event) is SKIPPED with its summary, not NOT GREEN', async () => {
  const home = await mkdtemp(join(tmpdir(), 'drill-home-'))
  try {
    const out = await drillWithCard(home, {
      id: 9001,
      state: 'queued',
      phase: 'not started',
      lead: null,
      summary: 'Ready: memory: the host takes 15 leads',
      timeline: [{ kind: 'filed' }, { kind: 'settled' }],
    })
    const lines = out.trim().split('\n')
    expect(lines.some((l) => l.startsWith('SKIPPED killed server: ') && l.includes('never admitted'))).toBe(true)
    expect(lines.some((l) => l.startsWith('SKIPPED lost program: ') && l.includes('never admitted'))).toBe(true)
    expect(lines.some((l) => l.startsWith('NOT GREEN killed server') || l.startsWith('NOT GREEN lost program'))).toBe(
      false,
    )
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}, 120_000)

test('a scratch case whose lead was admitted and then lost is NOT GREEN, not a wait', async () => {
  const home = await mkdtemp(join(tmpdir(), 'drill-home-'))
  try {
    const out = await drillWithCard(home, {
      id: 9001,
      state: 'queued',
      phase: 'not started',
      lead: null,
      summary: 'Ready: the lead was lost and is queued again',
      timeline: [{ kind: 'filed' }, { kind: 'admitted' }, { kind: 'lead_gone' }],
    })
    const lines = out.trim().split('\n')
    expect(lines.some((l) => l.startsWith('NOT GREEN killed server: '))).toBe(true)
    expect(lines.some((l) => l.startsWith('SKIPPED killed server:'))).toBe(false)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}, 120_000)

test('the deploy-killed case reads the lock factory deploy-lock writes, kills its holder and takes the lock again', async () => {
  const home = await mkdtemp(join(tmpdir(), 'drill-home-'))
  try {
    const out = await drillWithCard(
      home,
      { id: 9001, state: 'queued', phase: 'not started', lead: null, summary: 'Ready', timeline: [] },
      await Bun.file(TEMPLATE_MAKEFILE).text(),
    )
    expect(out.split('\n').find((line) => line.includes('deploy killed half way'))).toStartWith(
      'GREEN deploy killed half way: ',
    )
  } finally {
    await rm(home, { recursive: true, force: true })
  }
}, 120_000)
