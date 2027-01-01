// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { chmod, mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { REGENERATE_SUBJECT } from '@software-factory/contract'
import {
  BRANCH,
  calls,
  commitFile,
  dir,
  git,
  land,
  locks,
  masterMoves,
  masterOf,
  onMaster,
  origin,
  reviewReads,
  sleepers,
  stderrSays,
  state,
  until,
  useLandWorld,
  work,
  notPushedYet,
} from './land-support.ts'
import { gone } from './gone.ts'

/** `factory land` against a scratch repo (land-support.ts). A land spawns bun, git and the fakes many times: seconds each on a loaded host. */
setDefaultTimeout(60_000)
useLandWorld()

describe('factory land', () => {
  test('a fetch that fails after the merge is a warning: exit 0, and a rerun says merged', async () => {
    await writeFile(join(state, 'break-origin'), '')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: merge: #7 by squash')
    expect(result.err).toContain('land: report: landed, but the landed commits cannot be read')
    const again = await land().done
    expect(again.code).toBe(0)
    expect(again.err).toContain('land: pr: #7 is already merged')
  })

  /** A main checkout of origin beside the lead's worktree, which holds the factory branch: the layout a real land runs in. */
  async function mainAndWorktree(onBranch: string | null): Promise<{ main: string; wt: string }> {
    const main = join(dir, 'main')
    await git(dir, 'clone', '--quiet', origin, main)
    if (onBranch) await git(main, 'checkout', '--quiet', '-b', onBranch)
    await git(main, 'branch', BRANCH, `origin/${BRANCH}`)
    const wt = join(dir, 'wt')
    await git(main, 'worktree', 'add', '--quiet', wt, BRANCH)
    // git reports the resolved path (/private/tmp on macOS), so the report lines are compared with it
    return { main: await realpath(main), wt }
  }

  test('a competing worktree fetch after merge still reports the landed commits', async () => {
    const { main, wt } = await mainAndWorktree(null)
    const realGit = Bun.which('git')
    if (!realGit) throw new Error('git not found')
    const wrapper = join(dir, 'bin', 'git')
    await writeFile(
      wrapper,
      `#!/bin/sh
if [ "$*" = "fetch --quiet origin master" ] && [ -f "$LAND_STATE/merged" ]; then
  echo fetch >> "$LAND_STATE/report-fetches"
  [ "$LC_ALL" = C ] || { echo "report fetch needs the C locale" >&2; exit 1; }
  if [ ! -f "$LAND_STATE/raced" ]; then
    touch "$LAND_STATE/raced"
    "$LAND_REAL_GIT" -C "$LAND_OTHER_WORKTREE" fetch --quiet origin master || exit 1
    echo "error: cannot lock ref 'refs/remotes/origin/master': is at aaaa but expected bbbb" >&2
    exit 1
  fi
fi
exec "$LAND_REAL_GIT" "$@"
`,
    )
    await chmod(wrapper, 0o755)
    const result = await land([], { LAND_REAL_GIT: realGit, LAND_OTHER_WORKTREE: main, LC_ALL: 'en_US.UTF-8' }, wt).done
    expect(result.code).toBe(0)
    expect(result.out).toMatch(/^ {2}[0-9a-f]+ feat: the feature\n$/)
    expect(result.err).not.toContain('landed commits cannot be read')
    expect(await readFile(join(state, 'report-fetches'), 'utf8')).toBe('fetch\nfetch\n')
    expect(await git(main, 'rev-parse', 'HEAD')).toBe(await masterOf())
  })

  test('a fetch before the rebase that loses the ref to another one is read again', async () => {
    const realGit = Bun.which('git')
    if (!realGit) throw new Error('git not found')
    const wrapper = join(dir, 'bin', 'git')
    // the first fetch reads who merges and has its own retry: the second is the rebase's
    await writeFile(
      wrapper,
      `#!/bin/sh
if [ "$*" = "fetch --quiet origin master" ]; then
  echo fetch >> "$LAND_STATE/fetches"
  if [ "$(wc -l < "$LAND_STATE/fetches")" -eq 2 ]; then
    echo "error: cannot lock ref 'refs/remotes/origin/master': is at aaaa but expected bbbb" >&2
    exit 1
  fi
fi
exec "$LAND_REAL_GIT" "$@"
`,
    )
    await chmod(wrapper, 0o755)
    const result = await land([], { LAND_REAL_GIT: realGit }).done
    expect(result.err).not.toContain('refused')
    expect(result.code).toBe(0)
  })

  test('the main checkout is fast-forwarded to the landed head, so the deploy line ships it', async () => {
    const { main, wt } = await mainAndWorktree(null)
    const result = await land([], {}, wt).done
    expect(result.code).toBe(0)
    expect(await masterOf()).toBe(await git(wt, 'rev-parse', 'HEAD'))
    expect(await git(main, 'rev-parse', 'HEAD')).toBe(await masterOf())
    expect(result.err).toContain(`land: report: main checkout ${main} is at or past `)
  })

  test('a land run from the main checkout itself names its branch in the report, and does not move the default branch', async () => {
    const localMaster = await git(work, 'rev-parse', 'refs/heads/master')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain(`is on ${BRANCH}, not master: not fast-forwarded`)
    expect(await git(work, 'rev-parse', 'refs/heads/master')).toBe(localMaster)
  })

  test('a main checkout with a tracked change is left as it is, and the report says what to run', async () => {
    const { main, wt } = await mainAndWorktree(null)
    await writeFile(join(main, 'README.md'), 'edited\n')
    const before = await git(main, 'rev-parse', 'HEAD')
    const result = await land([], {}, wt).done
    expect(result.code).toBe(0)
    expect(await git(main, 'rev-parse', 'HEAD')).toBe(before)
    expect(result.err).toContain(`land: report: main checkout ${main} has tracked changes: not fast-forwarded to `)
  })

  test('a main checkout with commits of its own is not fast-forwarded, and the report names the refusal', async () => {
    const { main, wt } = await mainAndWorktree(null)
    await git(main, 'commit', '--quiet', '--allow-empty', '-m', 'chore: local')
    const before = await git(main, 'rev-parse', 'HEAD')
    const short = await git(main, 'rev-parse', '--short', 'HEAD')
    const result = await land([], {}, wt).done
    expect(result.code).toBe(0)
    expect(await git(main, 'rev-parse', 'HEAD')).toBe(before)
    expect(result.err).toContain(`land: report: main checkout ${main} could not fast-forward to `)
    expect(result.err).toContain(
      `it holds 1 commit(s) that master does not: ${short} chore: local. Land them from a branch`,
    )
  })

  test('a main checkout the owner moved off the default branch is left as it is, and the report says what to run', async () => {
    const { main, wt } = await mainAndWorktree('scratch')
    const before = await git(main, 'rev-parse', 'HEAD')
    const result = await land([], {}, wt).done
    expect(result.code).toBe(0)
    expect(await git(main, 'rev-parse', 'HEAD')).toBe(before)
    expect(result.err).toContain(
      `land: report: main checkout ${main} is on scratch, not master: not fast-forwarded; git -C ${main} pull --ff-only before a deploy`,
    )
  })

  test('a rerun that finds the pull request merged brings a main checkout that is behind up to the landed head', async () => {
    const { main, wt } = await mainAndWorktree(null)
    const before = await git(main, 'rev-parse', 'HEAD')
    expect((await land([], {}, wt).done).code).toBe(0)
    await git(main, 'reset', '--quiet', '--hard', before)
    const again = await land([], {}, wt).done
    expect(again.code).toBe(0)
    expect(again.err).toContain('land: pr: #7 is already merged')
    expect(await git(main, 'rev-parse', 'HEAD')).toBe(await masterOf())
  })

  test('a red master is refused by the guard unless --allow-red', async () => {
    await writeFile(join(state, 'master-runs'), '[{"status":"completed","conclusion":"failure","url":"https://ci/m"}]')
    const refused = await land().done
    expect(refused.code).toBe(1)
    expect(refused.err).toContain("land: guard: refused: master's last finished run is failure")
    const allowed = await land(['--allow-red']).done
    expect(allowed.code).toBe(0)
  })

  test('with a batch a red full run lets a land through at 119 minutes and refuses it at 121', async () => {
    await git(work, 'checkout', '--quiet', 'master')
    await git(work, 'pull', '--quiet', '--ff-only', 'origin', 'master')
    await mkdir(join(work, '.github', 'workflows'), { recursive: true })
    await writeFile(join(work, '.github', 'workflows', 'full.yml'), 'on: workflow_dispatch\n')
    await writeFile(
      join(work, 'project.yaml'),
      'name: app\nship:\n  - { via: pr }\nbatch: { changes: 10, after: 60m }\n',
    )
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '-m', 'chore: a batch')
    await git(work, 'push', '--quiet', 'origin', 'master')
    await git(work, 'checkout', '--quiet', BRANCH)
    await git(work, 'rebase', '--quiet', 'master')
    const redSince = (minutes: number) =>
      writeFile(
        join(state, 'master-runs'),
        JSON.stringify([
          {
            status: 'completed',
            conclusion: 'failure',
            url: 'https://ci/m',
            updatedAt: new Date(Date.now() - minutes * 60_000).toISOString(),
          },
        ]),
      )

    await redSince(121)
    const refused = await land().done
    expect(refused.code).toBe(1)
    expect(refused.err).toContain("land: guard: refused: master's last finished run of full.yml is failure")

    await redSince(119)
    const landed = await land().done
    expect(landed.code).toBe(0)
    expect(landed.err).toContain("master's batch run is red (https://ci/m), and lands go on")
  })

  test('a refusal on a red branch names the Issue that fixes it, by the built-in guard and by make merge-guard', async () => {
    await writeFile(join(state, 'master-runs'), '[{"status":"completed","conclusion":"failure","url":"https://ci/m"}]')
    await writeFile(join(state, 'issue-show'), JSON.stringify({ redBranchFix: 'issue_3' }))
    const builtIn = await land().done
    expect(builtIn.code).toBe(1)
    expect(builtIn.err).toContain('the fix: issue_3')
    expect(builtIn.err).toContain('factory issue defer issue_7 --attempt 1 --after issue_3')

    await writeFile(join(work, 'Makefile'), 'merge-guard:\n\t@exit 1\n')
    await git(work, 'add', 'Makefile')
    await git(work, 'commit', '--quiet', '-m', 'chore: guard')
    const own = await land().done
    expect(own.code).toBe(1)
    expect(own.err).toContain('make merge-guard refused (its reasons are above); the fix: issue_3')
  })

  test('a refusal on a red branch with no note says where to find the fix', async () => {
    await writeFile(join(state, 'master-runs'), '[{"status":"completed","conclusion":"failure","url":"https://ci/m"}]')
    await writeFile(join(state, 'issue-show'), JSON.stringify({ redBranchFix: null }))
    const refused = await land().done
    expect(refused.err).not.toContain('the fix:')
    expect(refused.err).toContain('factory issue list --repo')
  })

  test('a red master run no runner took is not counted', async () => {
    await writeFile(
      join(state, 'master-runs'),
      '[{"status":"completed","conclusion":"failure","url":"https://github.com/o/r/actions/runs/9"}]',
    )
    await writeFile(join(state, 'run-jobs'), '{"jobs":[{"conclusion":"cancelled","steps":[]}]}')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('actions/runs/9 never ran')
  })

  test('a branch with no pull request gets one after its push, and lands', async () => {
    await writeFile(join(state, 'no-pr'), '')
    const result = await land().done
    expect(result.err).not.toContain('refused')
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: pr: opened #7')
    const log = await calls()
    expect(log).toContain('gh pr create --fill --base master --head factory/7-1')
    expect(log).toContain('gh pr merge 7 --squash')
  })

  test("one authored commit beside the regenerate commit opens the pull request with that commit's title and body", async () => {
    await git(work, 'commit', '--quiet', '--amend', '-m', 'feat: the feature\n\nThe body says why.')
    await writeFile(join(work, 'table.txt'), 'generated\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '-m', 'chore: regenerate after rebase')
    await git(work, 'push', '--quiet', '--force', 'origin', BRANCH)
    await writeFile(join(state, 'no-pr'), '')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: pr: opened #7')
    expect(await calls()).toContain(
      `gh pr create --title feat: the feature --body The body says why. --base master --head ${BRANCH}`,
    )
  })

  test('several authored commits are titled by the Issue, never by the branch, and listed in the body', async () => {
    await writeFile(join(state, 'issue-show'), JSON.stringify({ filedTitle: 'Land: titled by the Issue' }))
    await commitFile('second.txt', 'fix: the second')
    await commitFile('third.txt', 'docs: the third')
    await commitFile('table.txt', REGENERATE_SUBJECT)
    await commitFile('plan.txt', 'docs(plan): move row land-title to done')
    await git(work, 'push', '--quiet', 'origin', BRANCH)
    await writeFile(join(state, 'no-pr'), '')
    const result = await land().done
    expect(result.code).toBe(0)
    const log = await calls()
    expect(log).toContain(
      `gh pr create --title Land: titled by the Issue --body - feat: the feature\n- fix: the second\n- docs: the third --base master --head ${BRANCH}`,
    )
    expect(log).not.toContain(`--title ${BRANCH}`)
  })

  test('an Issue show of another shape is named on stderr and the title falls back to the first feat or fix subject', async () => {
    await writeFile(join(state, 'issue-show'), JSON.stringify({ filedTitle: 42 }))
    await commitFile('second.txt', 'refactor: the second')
    await git(work, 'push', '--quiet', 'origin', BRANCH)
    await writeFile(join(state, 'no-pr'), '')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: factory issue show answered a shape this CLI does not read')
    expect(await calls()).toContain(
      `gh pr create --title feat: the feature --body - feat: the feature\n- refactor: the second --base master --head ${BRANCH}`,
    )
  })

  test('one placeholder commit is titled by the Issue, not by its subject, and the squash takes that title', async () => {
    await writeFile(join(state, 'issue-show'), JSON.stringify({ filedTitle: 'Land: titled by the Issue' }))
    await git(work, 'commit', '--quiet', '--amend', '-m', 'x')
    await writeFile(join(state, 'no-pr'), '')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: pr: "x" is no title: the Issue\'s title takes it')
    const log = await calls()
    expect(log).toContain('gh pr create --title Land: titled by the Issue --body')
    expect(log).toContain('--subject Land: titled by the Issue (#7)')
  })

  test('one commit with a typed subject keeps it as the pull request title and the squash subject', async () => {
    await git(work, 'commit', '--quiet', '--amend', '-m', 'fix(cli): keep the commit subject')
    await writeFile(join(state, 'no-pr'), '')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).not.toContain('is no title')
    const log = await calls()
    expect(log).toContain('gh pr create --fill --base master --head factory/7-1')
    expect(log).toContain('--subject fix(cli): keep the commit subject (#7)')
  })

  test('an existing pull request titled as a placeholder squashes under the Issue title', async () => {
    await writeFile(join(state, 'issue-show'), JSON.stringify({ filedTitle: 'Land: titled by the Issue' }))
    await writeFile(join(state, 'pr-title'), 'x')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await calls()).toContain('--subject Land: titled by the Issue (#7)')
  })

  test('a placeholder commit whose Issue read fails is refused, never landed as its own subject', async () => {
    await writeFile(join(state, 'issue-show-fails'), '')
    await git(work, 'commit', '--quiet', '--amend', '-m', 'x')
    await writeFile(join(state, 'no-pr'), '')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('factory issue show 7 failed: factory: no such Issue')
    expect(await calls()).not.toContain('gh pr create')
  })

  test('a placeholder commit with no Issue title lands under its own subject', async () => {
    await writeFile(join(state, 'issue-show'), JSON.stringify({ filedTitle: '' }))
    await git(work, 'commit', '--quiet', '--amend', '-m', 'x')
    await writeFile(join(state, 'no-pr'), '')
    const result = await land().done
    expect(result.err).not.toContain('refused')
    expect(result.code).toBe(0)
    expect(await calls()).toContain('--subject x (#7)')
  })

  test('a squash takes the pull request title as it stands at the merge, an edit during the CI wait included', async () => {
    await writeFile(join(state, 'on-checks'), `echo 'docs: the edited title' > ${join(state, 'pr-title')}\n`)
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await calls()).toContain('--subject docs: the edited title (#7)')
  })

  test('without the Issue title, several authored commits are titled by the first feat or fix subject', async () => {
    await commitFile('second.txt', 'refactor: the second')
    await git(work, 'push', '--quiet', 'origin', BRANCH)
    await writeFile(join(state, 'no-pr'), '')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await calls()).toContain(
      `gh pr create --title feat: the feature --body - feat: the feature\n- refactor: the second --base master --head ${BRANCH}`,
    )
  })

  test('--pr naming no pull request is refused, and none is opened', async () => {
    await writeFile(join(state, 'no-pr'), '')
    const result = await land(['--pr', '9']).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: pr: refused: no pull request #9')
    expect(await calls()).not.toContain('gh pr create')
  })

  /** A fake factory server that keeps every merge-window report. */
  function ledger() {
    const bodies: Record<string, unknown>[] = []
    const server = Bun.serve({
      // loopback by name: a wildcard `port: 0` can be given a port another test holds on 127.0.0.1, which then takes the requests
      hostname: '127.0.0.1',
      port: 0,
      fetch: async (request) => {
        bodies.push((await request.json()) as Record<string, unknown>)
        return Response.json({ released: true })
      },
    })
    return { bodies, url: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) }
  }

  test('a red head is refused before any lock file exists and no window is reported', async () => {
    await writeFile(join(state, 'checks'), '[{"name":"unit","bucket":"fail","link":"https://ci/9"}]')
    const seen = ledger()
    try {
      const result = await land([], { FACTORY_URL: seen.url }).done
      expect(result.code).toBe(1)
      expect(result.err).toContain('land: ci: refused: CI on')
      expect(result.err).not.toContain('lock: holding')
    } finally {
      await seen.stop()
    }
    expect(await gone(join(locks, 'app.merge.lock'))).toBe(true)
    expect(seen.bodies).toEqual([])
  })

  test('CI is awaited while another lead holds the window, and a green head merges after one confirming read', async () => {
    await notPushedYet()
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const run = land()
    // green is read twice before the lock is asked for
    while (((await calls()).match(/^gh pr checks/gm) ?? []).length < 2) await Bun.sleep(50)
    expect(await calls()).not.toContain('gh pr merge')
    expect(run.proc.exitCode).toBeNull()
    const before = (await calls()).match(/^gh pr checks/gm)?.length ?? 0
    holder.kill()
    const result = await run.done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: ci: green')
    const reads = (await calls()).match(/^gh pr checks/gm)?.length ?? 0
    // the window needs the one read of a head green before it and unchanged
    expect(reads - before).toBe(1)
    // once before the window and once inside it
    expect(result.err.match(/land: ci: green on \w+ \(/g)).toHaveLength(2)
  })

  test('a taken migration number (the repo merge guard refusing) is refused before the lock is asked for', async () => {
    await writeFile(join(work, 'Makefile'), 'merge-guard:\n\t@echo migration-taken >&2; exit 1\n')
    await git(work, 'add', 'Makefile')
    await git(work, 'commit', '--quiet', '-m', 'chore: a guard that refuses')
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('migration-taken')
    expect(result.err).toContain('land: guard: refused: make merge-guard refused')
    expect(result.err).not.toContain('lock: holding')
  })

  test('master moving during the CI wait skips the guard before the window: the window rebases, waits again and runs it', async () => {
    await writeFile(join(work, 'Makefile'), 'merge-guard:\n\t@echo guard-ran\n')
    await git(work, 'add', 'Makefile')
    await git(work, 'commit', '--quiet', '-m', 'chore: a guard')
    await writeFile(
      join(state, 'on-checks'),
      `cd "${join(dir, 'other')}" && git pull -q --rebase origin master && echo m > moved.txt && git add . && git commit -q -m 'chore: moved' && git push -q origin master\n`,
    )
    const result = await land().done
    expect(result.err).toContain('moved during the CI wait; the window rebases onto it and the guard runs there')
    expect(result.code).toBe(0)
    // once, inside the window
    expect(result.err.split('guard-ran').length - 1).toBe(1)
    expect(result.err).toContain('land: guard: make merge-guard is clear')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('the window report carries the step, head, allowRed, noCi and enteredGreen', async () => {
    await notPushedYet()
    const seen = ledger()
    try {
      const result = await land([], { FACTORY_URL: seen.url }).done
      expect(result.code).toBe(0)
    } finally {
      await seen.stop()
    }
    const head = await git(work, 'rev-parse', 'HEAD')
    expect(seen.bodies).toHaveLength(1)
    expect(seen.bodies[0]).toMatchObject({
      project: 'app',
      exitCode: 0,
      step: null,
      head,
      allowRed: false,
      noCi: false,
      enteredGreen: true,
    })
  })

  /** The repo's own `merge-disjoint` rule on master (a branch that changed the Makefile would overlap). */
  async function disjointRuleOnMaster(): Promise<void> {
    const guard = join(import.meta.dir, '..', '..', '..', 'scripts', 'merge-guard.ts')
    const other = join(dir, 'other')
    await writeFile(
      join(other, 'Makefile'),
      `merge-guard:\n\t@echo guard-ran\nmerge-disjoint:\n\t@bun ${guard} --disjoint\n`,
    )
    await git(other, 'add', 'Makefile')
    await git(other, 'commit', '--quiet', '-m', 'chore: a guard')
    await git(other, 'push', '--quiet', 'origin', 'master')
    await git(work, 'pull', '--quiet', '--rebase', 'origin', 'master')
  }

  /**
   * The repo's own `merge-disjoint` rule on master, and master moving by `file` during the CI wait, so the window
   * rebases onto it.
   */
  async function movedUnderDisjointRule(moved: string): Promise<void> {
    await notPushedYet()
    await disjointRuleOnMaster()
    await writeFile(
      join(state, 'on-checks'),
      `cd "${join(dir, 'other')}" && echo m > ${moved} && git add . && git commit -q -m 'chore: moved' && git push -q origin master\n`,
    )
  }

  /**
   * Master moves at the read of the checks number `read`: 1 and 2 are the two green reads before the window, 3 the window's
   * own confirming read, and a rebased head is read twice more (4 and 5). `body` writes the file master moves by.
   */
  async function movedAtRead(read: 3 | 4, body: string): Promise<void> {
    await writeFile(
      join(state, `on-checks-${read}`),
      `cd "${join(dir, 'other')}" && git pull -q --rebase origin master && ${body} && git add . && git commit -q -m 'chore: moved' && git push -q origin master\n`,
    )
  }

  /** The branch adds a line at the end of README.md, so master's line at its top rebases cleanly over the same file. */
  async function branchEditsReadme(): Promise<void> {
    await writeFile(join(work, 'README.md'), 'app\nfeature\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '-m', 'docs: a line in the readme')
  }

  const checkReads = async () => ((await calls()).match(/^gh pr checks/gm) ?? []).length
  const TOP_OF_README = "printf 'top\\napp\\n' > README.md"

  /** How many CI waits ended green. */
  const ciReads = (err: string) => err.match(/land: ci: green on [0-9a-f]+ \(/g)?.length ?? 0

  /** Master's project file states a batch, and master moves by `body` during the CI wait. */
  async function movedUnderBatch(body: string): Promise<void> {
    await notPushedYet()
    const other = join(dir, 'other')
    await writeFile(
      join(other, 'project.yaml'),
      'name: app\nship:\n  - { via: pr }\nbatch: { changes: 10, after: 60m }\n',
    )
    await git(other, 'add', 'project.yaml')
    await git(other, 'commit', '--quiet', '-m', 'chore: a batch')
    await git(other, 'push', '--quiet', 'origin', 'master')
    await git(work, 'pull', '--quiet', '--rebase', 'origin', 'master')
    await writeFile(
      join(state, 'on-checks'),
      `cd "${other}" && ${body} && git add . && git commit -q -m 'chore: moved' && git push -q origin master\n`,
    )
  }

  test('with a batch a clean rebase in the window merges without a second CI run, a shared file or not', async () => {
    await branchEditsReadme()
    await movedUnderBatch(TOP_OF_README)
    const result = await land().done
    expect(result.err).toContain('land: ci: skipped-disjoint on')
    expect(result.err).toContain('land: guard: contains the default branch')
    expect(result.code).toBe(0)
    expect(ciReads(result.err)).toBe(1)
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('without a batch the same rebase waits for the CI of the rebased head', async () => {
    await branchEditsReadme()
    await notPushedYet()
    await writeFile(
      join(state, 'on-checks'),
      `cd "${join(dir, 'other')}" && ${TOP_OF_README} && git add . && git commit -q -m 'chore: moved' && git push -q origin master\n`,
    )
    const result = await land().done
    expect(result.err).not.toContain('skipped-disjoint on')
    expect(result.code).toBe(0)
    expect(ciReads(result.err)).toBe(2)
  })

  test('a disjoint rebase in the window merges without a CI wait on the rebased head, and the report says so', async () => {
    await movedUnderDisjointRule('moved.txt')
    await writeFile(
      join(state, 'pushed-runs'),
      '[{"databaseId":11,"status":"queued"},{"databaseId":12,"status":"completed"},{"databaseId":13,"status":"in_progress"}]',
    )
    const seen = ledger()
    try {
      const result = await land([], { FACTORY_URL: seen.url }).done
      expect(result.err).toContain('land: ci: skipped-disjoint on')
      expect(result.code).toBe(0)
      // once, before the window
      expect(ciReads(result.err)).toBe(1)
    } finally {
      await seen.stop()
    }
    const head = await git(work, 'rev-parse', 'HEAD')
    expect(await masterOf()).toBe(head)
    expect(seen.bodies[0]).toMatchObject({ exitCode: 0, head, enteredGreen: false, ci: 'skipped-disjoint' })
    // only the unfinished runs of the pushed head, cancelled after the merge
    const made = await calls()
    expect(made).toContain(`gh run list --commit ${head} --event pull_request`)
    expect(made.match(/gh run cancel \d+/g)).toEqual(['gh run cancel 11', 'gh run cancel 13'])
    expect(made.indexOf('gh run cancel')).toBeGreaterThan(made.indexOf('gh pr merge'))
  })

  test('a run that cannot be cancelled is a line, and the land still lands', async () => {
    await movedUnderDisjointRule('moved.txt')
    await writeFile(join(state, 'pushed-runs'), '[{"databaseId":11,"status":"queued"}]')
    await writeFile(join(state, 'cancel-fails'), '')
    const result = await land().done
    expect(result.err).toContain('land: ci: run 11 is not cancelled: HTTP 409')
    expect(result.code).toBe(0)
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('a run listed only after the merge is cancelled while unfinished: the look repeats until it is listed', async () => {
    await movedUnderDisjointRule('moved.txt')
    await writeFile(
      join(state, 'late-runs'),
      '[{"databaseId":31,"status":"queued","createdAt":"2000-01-01T00:00:00Z"}]',
    )
    await writeFile(join(state, 'late-listed-on'), '2')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: ci: cancelled run 31')
    const made = await calls()
    const merged = made.indexOf('gh pr merge')
    expect(made.indexOf('gh run cancel 31')).toBeGreaterThan(merged)
    // after the merge: one read that lists nothing, then the read that lists the run
    expect(made.slice(merged).match(/gh run list/g)?.length).toBe(2)
  })

  test('a run created after the merge is not cancelled, and the look ends at its bound with one line', async () => {
    await movedUnderDisjointRule('moved.txt')
    await writeFile(
      join(state, 'late-runs'),
      '[{"databaseId":32,"status":"queued","createdAt":"2100-01-01T00:00:00Z"}]',
    )
    await writeFile(join(state, 'late-listed-on'), '1')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('is listed from before the merge: none is cancelled')
    expect(await calls()).not.toContain('gh run cancel')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('no run ever listed after a merge that took no CI ends at the bound with one line and exit 0', async () => {
    await movedUnderDisjointRule('moved.txt')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('is listed from before the merge: none is cancelled')
    expect(await calls()).not.toContain('gh run cancel')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('a failed read after the merge does not end the look: the next read lists the run', async () => {
    await movedUnderDisjointRule('moved.txt')
    await writeFile(
      join(state, 'late-runs'),
      '[{"databaseId":33,"status":"queued","createdAt":"2000-01-01T00:00:00Z"}]',
    )
    await writeFile(join(state, 'late-listed-on'), '2')
    await writeFile(join(state, 'late-blip'), '')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: ci: cancelled run 33')
    expect(result.err).not.toContain('the runs of')
    expect(result.err).not.toContain('is listed from before the merge')
  })
  test('a completed run listed first does not end the look: an unfinished run listed on a later read is cancelled', async () => {
    await movedUnderDisjointRule('moved.txt')
    await writeFile(
      join(state, 'late-first'),
      '[{"databaseId":34,"status":"completed","createdAt":"2000-01-01T00:00:00Z"}]',
    )
    await writeFile(
      join(state, 'late-runs'),
      '[{"databaseId":34,"status":"completed","createdAt":"2000-01-01T00:00:00Z"},{"databaseId":35,"status":"queued","createdAt":"2000-01-01T00:00:00Z"}]',
    )
    await writeFile(join(state, 'late-listed-on'), '2')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: ci: cancelled run 35')
    expect(await calls()).not.toContain('gh run cancel 34')
  })
  test('an overlapping rebase in the window still waits for CI on the rebased head', async () => {
    // a lockfile binds every change to every other
    await movedUnderDisjointRule('bun.lock')
    const result = await land().done
    expect(result.err).toContain('merge-guard: refused: a shared file changed: bun.lock')
    expect(result.err).not.toContain('skipped-disjoint on')
    expect(result.code).toBe(0)
    expect(ciReads(result.err)).toBe(2)
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('a repo the factory may merge as an admin keeps the CI wait on a disjoint rebase', async () => {
    await onMaster('name: app\nmerge: factory\nship:\n  - { via: pr }\n')
    await git(join(dir, 'other'), 'pull', '--quiet', '--rebase', 'origin', 'master')
    await movedUnderDisjointRule('moved.txt')
    const result = await land().done
    expect(result.err).not.toContain('skipped-disjoint on')
    expect(result.code).toBe(0)
    expect(ciReads(result.err)).toBe(2)
  })

  test('a default branch that gains a docs/plan commit while the window waits merges in the same window, on the disjoint check', async () => {
    await notPushedYet()
    await disjointRuleOnMaster()
    await movedAtRead(3, 'mkdir -p docs/plan && echo row > docs/plan/row.yaml')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('moved under the window: the window rebases onto it')
    expect(result.err).toContain('land: ci: skipped-disjoint on')
    // the two reads before the window and the window's own: no CI is waited for on the rebased head
    expect(await checkReads()).toBe(3)
    expect(await calls()).toContain('gh pr merge')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('a default branch that moves a file the branch also changes while the window waits gets one more CI wait, then merges', async () => {
    await notPushedYet()
    await branchEditsReadme()
    await disjointRuleOnMaster()
    await movedAtRead(3, TOP_OF_README)
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('moved under the window: the window rebases onto it')
    expect(result.err).toContain('the rebase brought in files the change touches: README.md')
    expect(result.err).not.toContain('skipped-disjoint on')
    // the window's confirming read, then the two reads of the rebased head
    expect(await checkReads()).toBe(5)
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('a default branch that moves again in the window it moved in refuses, as before', async () => {
    await notPushedYet()
    await branchEditsReadme()
    await disjointRuleOnMaster()
    await movedAtRead(3, TOP_OF_README)
    await movedAtRead(4, "printf 'more\\ntop\\napp\\n' > README.md")
    const head = await git(work, 'rev-parse', 'HEAD')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('moved under the window')
    expect(await calls()).not.toContain('gh pr merge')
    expect(await masterOf()).not.toBe(head)
  })

  test('a refusal inside the window is reported with its step, the head was still entered green', async () => {
    await notPushedYet()
    await writeFile(join(state, 'master-runs'), '[{"status":"completed","conclusion":"failure","url":"https://ci/m"}]')
    const seen = ledger()
    try {
      const result = await land([], { FACTORY_URL: seen.url }).done
      expect(result.code).toBe(1)
      expect(result.err).toContain("land: guard: refused: master's last finished run is failure")
    } finally {
      await seen.stop()
    }
    expect(seen.bodies[0]).toMatchObject({
      exitCode: 1,
      step: 'guard',
      allowRed: false,
      noCi: false,
      enteredGreen: true,
    })
  })

  test('a cancelled check in the window is refused at ci and reported as ci-wait', async () => {
    // master moves during the first wait, so the window reads CI again, on the rebased head, and finds it cancelled
    await writeFile(
      join(state, 'on-checks'),
      `cd "${join(dir, 'other')}" && git pull -q --rebase origin master && echo m > moved.txt && git add . && git commit -q -m 'chore: moved' && git push -q origin master\n`,
    )
    // the checks of a head that holds master's new file
    await writeFile(join(state, 'breaks'), 'moved.txt')
    await writeFile(join(state, 'red'), '[{"name":"unit","bucket":"cancel"}]')
    const seen = ledger()
    try {
      const result = await land([], { FACTORY_URL: seen.url }).done
      expect(result.code).toBe(1)
      expect(result.err).toContain('lock: holding')
      expect(result.err).toContain('land: ci: refused: CI on')
    } finally {
      await seen.stop()
    }
    expect(seen.bodies[0]).toMatchObject({ exitCode: 1, step: 'ci-wait' })
  })

  test('a window never held is reported refused at the lock, and a --no-ci call says it was not proven green', async () => {
    await writeFile(join(work, 'Makefile'), 'check:\n\t@true\n')
    await git(work, 'add', 'Makefile')
    await git(work, 'commit', '--quiet', '-m', 'chore: a check')
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const seen = ledger()
    try {
      const result = await land(['--no-ci'], { FACTORY_URL: seen.url, FACTORY_MERGE_LOCK_WAIT_MS: '100' }).done
      expect(result.code).toBe(75)
    } finally {
      await seen.stop()
    }
    expect(seen.bodies[0]).toMatchObject({
      acquiredAt: null,
      exitCode: 75,
      step: 'lock',
      noCi: true,
      enteredGreen: false,
    })
  })

  test('a head the rebase moved after CI was read is not entered green, and the report names the head that landed', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const seen = ledger()
    try {
      const run = land([], { FACTORY_URL: seen.url, FACTORY_LAND_REBASE_POLL_MS: '0' }, work, true)
      await stderrSays(run, 'place 1 in line')
      const before = await reviewReads()
      await masterMoves('second.txt', 'second\n')
      await until(async () => (await reviewReads()) > before)
      holder.kill()
      expect((await run.done).code).toBe(0)
    } finally {
      await seen.stop()
    }
    expect(seen.bodies[0]).toMatchObject({
      exitCode: 0,
      step: null,
      head: await git(work, 'rev-parse', 'HEAD'),
      enteredGreen: false,
    })
  })

  test('a window never held is not entered green even when CI was green before it', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const seen = ledger()
    try {
      const result = await land([], { FACTORY_URL: seen.url, FACTORY_MERGE_LOCK_WAIT_MS: '100' }).done
      expect(result.code).toBe(75)
    } finally {
      await seen.stop()
    }
    expect(seen.bodies[0]).toMatchObject({ acquiredAt: null, step: 'lock', noCi: false, enteredGreen: false })
  })
})
