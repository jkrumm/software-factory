// heavy: apps/cli/test/landing.paths
import { describe, expect, setDefaultTimeout, test } from 'bun:test'
import { chmod, mkdir, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { whenWords } from '@software-factory/contract'
import { gone } from './gone.ts'
import {
  BRANCH,
  calls,
  dir,
  git,
  land,
  locks,
  masterOf,
  origin,
  state,
  stderrSays,
  until,
  useLandWorld,
  work,
} from './land-support.ts'

/** `factory land` against a scratch repo (land-support.ts). A land spawns bun, git and the fakes many times: seconds each on a loaded host. */
setDefaultTimeout(60_000)
useLandWorld()

describe('factory land', () => {
  /** What agw answers for the squash of covered commits once the base has moved since their review. */
  const STALE_SQUASH =
    '{"covered":false,"commits":[{"sha":"abc1234def","required":"deep","reason":"stale"}],"uncovered":["abc1234def"]}'

  test('a squash of the checked head on the checked base is not asked of agw again', async () => {
    await writeFile(join(state, 'squash'), '')
    await writeFile(join(state, 'covered-landed'), STALE_SQUASH)
    await writeFile(join(work, 'NOTES.md'), 'notes\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '-m', 'docs: the notes')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await masterOf()).not.toBe(await git(work, 'rev-parse', 'HEAD'))
    expect(result.err).not.toContain('landed without a review')
  })

  test('a squash onto a base the review check did not see is still asked of agw, and reported', async () => {
    await writeFile(join(state, 'squash'), '')
    await writeFile(join(state, 'covered-landed'), STALE_SQUASH)
    // a push to master that went past the window, between the checks and the merge
    await writeFile(
      join(state, 'on-merge'),
      'g() { git --git-dir="$LAND_ORIGIN" "$@"; }\ng update-ref refs/heads/master "$(g commit-tree "master^{tree}" -p master -m past-the-window)"\n',
    )
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: report: abc1234 landed without a review that matches it (stale)')
    expect(result.err).toContain('--thread factory-7-landed')
  })

  test('the wait for CI is marked on the host while it lasts, and taken back once CI answered', async () => {
    const marked = async () => {
      const lines = (await readdir(locks).catch(() => [])).filter((name) => name.endsWith('.ci.waits'))
      return (await Promise.all(lines.map((name) => readdir(join(locks, name))))).flat()
    }
    await writeFile(join(state, 'checks'), '[{"name":"ci","bucket":"pending"}]')
    const run = land()
    await until(async () => (await marked()).length === 1)
    await writeFile(join(state, 'checks'), '[{"name":"ci","bucket":"pass"}]')
    expect((await run.done).code).toBe(0)
    expect(await marked()).toEqual([])
  })

  test('a light commit needs no review', async () => {
    await writeFile(
      join(state, 'covered'),
      '{"covered":false,"commits":[{"sha":"b","required":"light","coveredBy":null}],"uncovered":["b"]}',
    )
    expect((await land().done).code).toBe(0)
  })

  test('an uncovered commit agw lists without an entry of its own is refused', async () => {
    await writeFile(join(state, 'covered'), '{"covered":false,"commits":[],"uncovered":["cccccccccc"]}')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused: 1 commit(s) need a review: ccccccc (unknown)')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('a check set that is all skipped is no CI: refused, never merged', async () => {
    await writeFile(join(state, 'checks'), '[{"name":"ci","bucket":"skipping"}]')
    const result = await land([], { FACTORY_LAND_NO_RUN_MS: '200' }).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: ci: refused: no CI check on')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('a status from another service that passes before the CI workflow run registers is not green: waits, never merged', async () => {
    await writeFile(join(state, 'checks'), '[{"name":"Vercel","bucket":"pass","link":"https://vercel.com/o/app"}]')
    await writeFile(join(state, 'head-runs'), '[]')
    const result = await land([], { FACTORY_LAND_CI_MINUTES: '0.02', FACTORY_LAND_POLL_MS: '10' }).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: ci: waiting for the CI workflow run on')
    expect(result.err).toContain('factory land --no-ci')
    expect(result.err).not.toContain('ci: green')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('no CI run on the head: a status from another service that passes beside a skipped check waits, never merged', async () => {
    await writeFile(join(state, 'head-runs'), '[]')
    await writeFile(
      join(state, 'checks'),
      '[{"name":"Vercel","bucket":"pass","link":"https://vercel.com/o/app"},{"name":"ci","bucket":"skipping","link":"https://github.com/o/app/actions/runs/1/job/1"}]',
    )
    const result = await land([], { FACTORY_LAND_CI_MINUTES: '0.02', FACTORY_LAND_POLL_MS: '10' }).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: ci: waiting for the CI workflow run on')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('every check passed and the CI workflow never registers a run: refused early, naming it and the workflows the head holds', async () => {
    await mkdir(join(work, '.github', 'workflows'), { recursive: true })
    await writeFile(join(work, '.github', 'workflows', 'validate.yml'), 'name: Validate\n')
    await writeFile(join(work, '.github', 'workflows', 'release.yml'), 'name: Release\n')
    await git(work, 'add', '.github')
    await git(work, 'commit', '--quiet', '-m', 'ci: validate')
    await writeFile(join(state, 'head-runs'), '[]')
    const result = await land([], { FACTORY_LAND_NO_RUN_MS: '200', FACTORY_LAND_POLL_MS: '10' }).done
    expect(result.code).toBe(1)
    expect(result.err).toMatch(/land: ci: refused: no run of ci\.yml on [0-9a-f]{7} \d+s after every check passed/)
    expect(result.err).toContain('has no ci.yml, only: release.yml, validate.yml')
    expect(result.err).toContain('set ciWorkflow')
    expect(result.err).not.toContain('--no-ci')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('a repo whose only workflow is check.yml and names none: that workflow is the CI, and the land log names its run', async () => {
    await mkdir(join(work, '.github', 'workflows'), { recursive: true })
    await writeFile(join(work, '.github', 'workflows', 'check.yml'), 'name: check\n')
    await git(work, 'add', '.github')
    await git(work, 'commit', '--quiet', '-m', 'ci: check')
    await writeFile(join(state, 'head-runs'), '[]')
    await writeFile(
      join(state, 'head-other-runs'),
      '[{"status":"completed","conclusion":"success","url":"https://github.com/o/app/actions/runs/9"}]',
    )
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('check.yml run https://github.com/o/app/actions/runs/9')
    expect(await calls()).toContain('--workflow check.yml')
    expect(await calls()).not.toContain('--workflow ci.yml')
  })

  test('the named workflow is on the head and never ran: the refusal also names a late start and a paths filter', async () => {
    await mkdir(join(work, '.github', 'workflows'), { recursive: true })
    await writeFile(join(work, '.github', 'workflows', 'ci.yml'), 'name: ci\n')
    await git(work, 'add', '.github')
    await git(work, 'commit', '--quiet', '-m', 'ci: workflow')
    await writeFile(join(state, 'head-runs'), '[]')
    const result = await land([], { FACTORY_LAND_NO_RUN_MS: '200', FACTORY_LAND_POLL_MS: '10' }).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('after every check passed; .github/workflows on this head has: ci.yml')
    expect(result.err).toContain('factory land --no-ci')
  })

  test('a CI run the commit list misses during a GitHub Actions outage is found by the run its check links to', async () => {
    await writeFile(join(state, 'head-runs'), '[]')
    await writeFile(
      join(state, 'run-1'),
      JSON.stringify({
        head_sha: '@head@',
        path: '.github/workflows/ci.yml',
        status: 'completed',
        conclusion: 'success',
        html_url: 'https://github.com/o/app/actions/runs/1',
      }),
    )
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('ci: green')
    expect(result.err).not.toContain('after every check passed')
    expect(await calls()).toContain('gh api repos/{owner}/{repo}/actions/runs/1')
    expect(await calls()).toContain('gh pr merge')
  })

  test('a run list that cannot be read is answered by the run its check links to', async () => {
    await writeFile(join(state, 'head-runs-blip'), '')
    await writeFile(
      join(state, 'run-1'),
      JSON.stringify({
        head_sha: '@head@',
        path: '.github/workflows/ci.yml',
        status: 'completed',
        conclusion: 'success',
        html_url: 'https://github.com/o/app/actions/runs/1',
      }),
    )
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('ci: green')
    expect(await calls()).toContain('gh pr merge')
  })

  test('a job GitHub leaves in_progress after its CI run succeeded is finished: green on the first look, merged', async () => {
    await writeFile(
      join(state, 'checks'),
      '[{"name":"ci","bucket":"pass","link":"https://github.com/o/app/actions/runs/1/job/1"},{"name":"lanes","bucket":"pending","link":"https://github.com/o/app/actions/runs/1/job/2"}]',
    )
    await writeFile(
      join(state, 'run-1'),
      JSON.stringify({
        head_sha: '@head@',
        path: '.github/workflows/ci.yml',
        status: 'completed',
        conclusion: 'success',
        html_url: 'https://github.com/o/app/actions/runs/1',
      }),
    )
    await writeFile(join(state, 'head-runs'), '[]')
    const result = await land([], { FACTORY_LAND_CI_MINUTES: '0.02', FACTORY_LAND_POLL_MS: '10' }).done
    expect(result.code).toBe(0)
    expect(result.err).toContain('ci: green')
    expect(await calls()).toContain('gh pr merge')
  })

  test('a check of another service still pending beside a CI run that completed green waits, never merged', async () => {
    await writeFile(
      join(state, 'checks'),
      '[{"name":"ci","bucket":"pass","link":"https://github.com/o/app/actions/runs/1/job/1"},{"name":"slow","bucket":"pending"}]',
    )
    await writeFile(
      join(state, 'run-1'),
      JSON.stringify({
        head_sha: '@head@',
        path: '.github/workflows/ci.yml',
        status: 'completed',
        conclusion: 'success',
        html_url: 'https://github.com/o/app/actions/runs/1',
      }),
    )
    await writeFile(join(state, 'head-runs'), '[]')
    const result = await land([], { FACTORY_LAND_CI_MINUTES: '0.02', FACTORY_LAND_POLL_MS: '10' }).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('still runs after')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('a check still pending holds the missing CI run open: no early refusal', async () => {
    await writeFile(join(state, 'checks'), '[{"name":"Vercel","bucket":"pass"},{"name":"slow","bucket":"pending"}]')
    await writeFile(join(state, 'head-runs'), '[]')
    const result = await land([], {
      FACTORY_LAND_NO_RUN_MS: '100',
      FACTORY_LAND_CI_MINUTES: '0.02',
      FACTORY_LAND_POLL_MS: '10',
    }).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('still runs after')
    expect(result.err).not.toContain('after every check passed')
  })

  test('a PR Commenter run that passes while the CI run is queued is not green: waits, never merged', async () => {
    await writeFile(
      join(state, 'checks'),
      '[{"name":"comment","bucket":"pass","link":"https://github.com/o/app/actions/runs/2/job/2"}]',
    )
    await writeFile(
      join(state, 'head-runs'),
      '[{"status":"queued","conclusion":"","url":"https://github.com/o/app/actions/runs/3"}]',
    )
    const result = await land([], { FACTORY_LAND_CI_MINUTES: '0.02', FACTORY_LAND_POLL_MS: '10' }).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: ci: CI run on')
    expect(result.err).toContain('is queued')
    expect(result.err).not.toContain('ci: green')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('time in the runner queue is no CI wait: a run queued past the CI minutes goes green and lands, never refused', async () => {
    const green = {
      checks: await Bun.file(join(state, 'checks')).text(),
      runs: await Bun.file(join(state, 'head-runs')).text(),
    }
    await writeFile(join(state, 'checks'), '[{"name":"ci","bucket":"pending","state":"QUEUED"}]')
    await writeFile(
      join(state, 'head-runs'),
      '[{"status":"queued","conclusion":"","url":"https://github.com/o/app/actions/runs/1"}]',
    )
    // the queue must outlast the CI bound: a wait that counted its time in the queue would refuse before the flip
    const CI_MINUTES = '0.1'
    const running = land([], { FACTORY_LAND_CI_MINUTES: CI_MINUTES, FACTORY_LAND_POLL_MS: '10' }, work, true)
    // the flip waits for the land to say it is queued, not for a delay: a loaded host can take seconds to reach the queue
    await stderrSays(running, 'is queued')
    const queuedSince = Date.now()
    await until(async () => Date.now() - queuedSince >= Number(CI_MINUTES) * 60_000 + 1000)
    await writeFile(join(state, 'head-runs'), green.runs)
    await writeFile(join(state, 'checks'), green.checks)
    const result = await running.done
    expect(result.code).toBe(0)
    expect(result.err).toContain('is queued')
    expect(result.err).toContain('ci: green')
    expect(await calls()).toContain('gh pr merge')
  })

  test('a queue that outlasts its own bound is refused', async () => {
    await writeFile(join(state, 'checks'), '[{"name":"ci","bucket":"pending","state":"QUEUED"}]')
    await writeFile(
      join(state, 'head-runs'),
      '[{"status":"queued","conclusion":"","url":"https://github.com/o/app/actions/runs/1"}]',
    )
    const env = { FACTORY_LAND_CI_MINUTES: '0.02', FACTORY_LAND_QUEUE_MINUTES: '0.04', FACTORY_LAND_POLL_MS: '10' }
    const refused = await land([], env).done
    expect(refused.code).toBe(1)
    expect(refused.err).toContain('still waits for a runner after')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('a check running beside a queued one spends the CI wait', async () => {
    await writeFile(
      join(state, 'checks'),
      '[{"name":"core","bucket":"pending","state":"IN_PROGRESS"},{"name":"gate","bucket":"pending","state":"QUEUED"}]',
    )
    await writeFile(
      join(state, 'head-runs'),
      '[{"status":"in_progress","conclusion":"","url":"https://github.com/o/app/actions/runs/1"}]',
    )
    const result = await land([], { FACTORY_LAND_CI_MINUTES: '0.02', FACTORY_LAND_POLL_MS: '10' }).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('still runs after')
  })

  test('a CI run that finished red is refused even when the checks read green', async () => {
    await writeFile(
      join(state, 'head-runs'),
      '[{"status":"completed","conclusion":"failure","url":"https://github.com/o/app/actions/runs/1"}]',
    )
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: ci: refused: CI on')
    expect(result.err).toContain('finished failure')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('a red job whose log holds terminal colours shows its failing test names, never the escape sequences', async () => {
    await writeFile(
      join(state, 'checks'),
      '[{"name":"unit","bucket":"fail","link":"https://github.com/o/app/actions/runs/1/job/1"}]',
    )
    await writeFile(
      join(state, 'job-log'),
      '2026-01-01T00:00:00.0000000Z \u001b[31m FAIL \u001b[0msrc/load.spec.ts > loads the page\n' +
        '2026-01-01T00:00:00.5000000Z \u001b[38:5:196mred\u001b[0m \u001b]8;;https://example.com\u0007link\u001b]8;;\u0007\n' +
        '2026-01-01T00:00:01.0000000Z ##[error]Process completed with exit code 1.\n',
    )
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('src/load.spec.ts > loads the page')
    expect(result.err).not.toContain('\u001b')
  })

  test('a cancelled CI run is superseded: the success run behind it is the CI of the head', async () => {
    await writeFile(
      join(state, 'head-runs'),
      '[{"status":"completed","conclusion":"cancelled","url":"https://github.com/o/app/actions/runs/5"},{"status":"completed","conclusion":"success","url":"https://github.com/o/app/actions/runs/1"}]',
    )
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: ci: green')
    expect(await calls()).toContain('gh pr merge 7')
  })

  test('a failed read of the CI runs is not read as a run still queued: it waits and says so', async () => {
    await writeFile(join(state, 'head-runs-blip'), '')
    const result = await land([], { FACTORY_LAND_CI_MINUTES: '0.02', FACTORY_LAND_POLL_MS: '10' }).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('gh could not read the CI runs on')
    expect(result.err).toContain('the CI runs on')
    expect(result.err).not.toContain('waiting for the CI workflow run')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('a second run after a failed push resumes and lands', async () => {
    const hook = join(origin, 'hooks', 'pre-receive')
    await writeFile(hook, `#!/bin/sh\n[ -f "${join(state, 'reject')}" ] && { echo rejected >&2; exit 1; }\nexit 0\n`)
    await chmod(hook, 0o755)
    await writeFile(join(state, 'reject'), '')
    const before = await masterOf()
    const failed = await land().done
    expect(failed.code).toBe(1)
    expect(failed.err).toContain('land: push: refused:')
    expect(failed.err).toContain('land: next: factory land again')
    expect(await masterOf()).toBe(before)
    expect(await gone(join(locks, 'app.merge.lock'))).toBe(true)

    await rm(join(state, 'reject'))
    const again = await land().done
    expect(again.code).toBe(0)
    expect(again.err).toContain('land: rebase: already on origin/master')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))

    const third = await land().done
    expect({ code: third.code, err: third.err }).toMatchObject({ code: 0 })
    expect(third.err).toContain('land: pr: #7 is already merged')
  })
})

describe('factory land: who else has a red test', () => {
  const RED = '[{"name":"unit","bucket":"fail","link":"https://github.com/o/app/actions/runs/1/job/1"}]'
  const NAME = 'mail > sends the letter'
  const LOG = ['src/mail.test.ts:', `(fail) ${NAME} [12.00ms]`, '##[error]Process completed with exit code 1.']
    .map((line) => `2026-01-01T00:00:00.0000000Z ${line}`)
    .join('\n')
  const SINCE = '2026-12-30T21:40:00.000Z'
  const HOUR = whenWords(SINCE, { timeZone: 'UTC' }).slice(-5)

  const redCi = async (log = LOG) => {
    await writeFile(join(state, 'checks'), RED)
    await writeFile(join(state, 'job-log'), `${log}\n`)
  }
  const ledgerSays = (entry: { on: string[]; greenOnRerun?: number; issue?: string; file?: string }) =>
    writeFile(
      join(state, 'test-failures'),
      JSON.stringify({
        ci: {
          tests: [
            {
              file: entry.file ?? 'src/mail.test.ts',
              name: NAME,
              branches: entry.on.length,
              on: entry.on,
              since: SINCE,
              greenOnRerun: entry.greenOnRerun ?? 0,
              issue: entry.issue ?? null,
            },
          ],
        },
      }),
    )
  const refused = async () => {
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: ci: refused: CI on')
    expect(result.err).toContain('gh run rerun --failed <run id>')
    expect(await calls()).not.toContain('gh pr merge')
    return result.err
  }

  test('red on other branches, with the Issue that has it and its reruns: the own branch is not counted', async () => {
    await redCi()
    const on = [BRANCH, 'factory/1-1', 'factory/2-1', 'factory/3-1', 'factory/4-1']
    await ledgerSays({ on, issue: 'issue_123', greenOnRerun: 2 })
    const err = await refused()
    expect(err).toContain(
      `ci: ${NAME} is also red on 4 other branches since ${HOUR}, issue_123 has it and went green on a rerun 2 times`,
    )
    expect(err.indexOf('##[error]')).toBeLessThan(err.indexOf(`ci: ${NAME}`))
    expect(await calls()).toContain(
      'factory read test-failures --repo=app --hours=24 --test=sends the letter --format=json',
    )
  })

  test('red on other branches that no Issue has', async () => {
    await redCi()
    await ledgerSays({ on: ['factory/1-1', 'factory/2-1'] })
    expect(await refused()).toContain(`ci: ${NAME} is red on 2 other branches since ${HOUR}, no Issue has it\n`)
  })

  test('red on the own branch alone is red on no other branch', async () => {
    await redCi()
    await ledgerSays({ on: [BRANCH] })
    expect(await refused()).toContain(`ci: ${NAME} is red on no other branch in 24 hours`)
  })

  test('a test whose file is stored with a key shape taken out is still found', async () => {
    await redCi(LOG.replace('src/mail.test.ts:', 'src/pk-storage-adapter.test.ts:'))
    await ledgerSays({ on: ['factory/1-1'], file: 'src/[redacted].test.ts' })
    expect(await refused()).toContain(`ci: ${NAME} is red on 1 other branch since ${HOUR}, no Issue has it`)
  })

  test('a server that is down is said in a line, and the refusal stands as it was', async () => {
    await redCi()
    await writeFile(join(state, 'reds-down'), '{"error":{"message":"the server does not answer"}}\n')
    expect(await refused()).toContain('ci: other branches could not be asked: the server does not answer')
  })

  test('a read with no answer is cut off and said in a line', async () => {
    await redCi()
    await writeFile(join(state, 'reds-hang'), '')
    expect(await refused()).toContain('ci: other branches could not be asked: no answer in time')
  })

  test('a log that names no test is followed by no line and asks nothing', async () => {
    await redCi('2026-01-01T00:00:00.0000000Z ##[error]Process completed with exit code 2.')
    const err = await refused()
    expect(err).not.toContain('other branch')
    expect(await calls()).not.toContain('factory read test-failures')
  })

  test('a red inside the merge window says the same', async () => {
    // master moves during the first wait, so the window reads CI again, on the rebased head, and finds it red
    await writeFile(
      join(state, 'on-checks'),
      `cd "${join(dir, 'other')}" && git pull -q --rebase origin master && echo m > moved.txt && git add . && git commit -q -m 'chore: moved' && git push -q origin master\n`,
    )
    await writeFile(join(state, 'breaks'), 'moved.txt')
    await writeFile(join(state, 'red'), RED)
    await writeFile(join(state, 'job-log'), `${LOG}\n`)
    await ledgerSays({ on: ['factory/1-1'] })
    const err = await refused()
    expect(err).toContain('lock: holding')
    expect(err).toContain(`ci: ${NAME} is red on 1 other branch since ${HOUR}, no Issue has it`)
  })
})
