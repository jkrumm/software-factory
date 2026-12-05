import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pollGap } from '../src/land.ts'

/**
 * `factory land` against a scratch repo: a bare origin, a clone on a factory branch, and a fake `gh` and `agw` on PATH
 * whose answers live in files of a state directory. The fake `gh pr merge` moves origin's master to the head it is given.
 */
const BIN = join(import.meta.dir, '..', 'bin', 'factory.ts')
const BRANCH = 'factory/7-1'

let dir = ''
let origin = ''
let work = ''
let state = ''
let locks = ''
const sleepers: ReturnType<typeof Bun.spawn>[] = []

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const proc = Bun.spawn(['git', ...args], { cwd, env: { ...process.env, ...GIT_ENV }, stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  if (code !== 0) throw new Error(`git ${args.join(' ')}: ${err}`)
  return out.trim()
}

const FAKE_GH = `#!/bin/sh
S="$LAND_STATE"
echo "gh $*" >> "$S/calls"
case "$1 $2" in
  "pr view")
    case "$*" in *reviewDecision*) [ -f "$S/decision-fails" ] && { echo "dial tcp: i/o timeout" >&2; exit 1; }; printf '{"reviewDecision":"%s","author":{"login":"lead"},"reviews":%s}' "$(cat "$S/review-decision" 2>/dev/null)" "$(cat "$S/reviews" 2>/dev/null || echo '[]')"; exit 0 ;; esac
    [ -f "$S/no-pr" ] && { echo "no pull requests found" >&2; exit 1; }
    [ -f "$S/blip" ] && [ "$(grep -c '^gh pr view' "$S/calls")" = 2 ] && { echo "dial tcp: i/o timeout" >&2; exit 1; }
    [ -f "$S/blip-twice" ] && case "$(grep -c '^gh pr view' "$S/calls")" in 2|4) echo "dial tcp: i/o timeout" >&2; exit 1 ;; esac
    [ -f "$S/gh-fail" ] && { echo "GraphQL: Could not resolve to a Repository with the name 'o/app'." >&2; exit 1; }
    head=$(git --git-dir="$LAND_ORIGIN" rev-parse "refs/heads/$LAND_BRANCH" 2>/dev/null)
    number=$(cat "$S/number" 2>/dev/null || echo 7)
    if [ -f "$S/merged" ]; then
      # a merged pull request keeps the head it merged, whatever the branch does next
      printf '{"number":%s,"state":"MERGED","url":"https://github.com/o/app/pull/%s","headRefOid":"%s","baseRefName":"%s","mergeCommit":{"oid":"%s"}}' "$number" "$number" "$(cat "$S/merged-head")" "\${LAND_BASE:-master}" "$(cat "$S/merged")"
    else
      printf '{"number":%s,"state":"OPEN","url":"https://github.com/o/app/pull/%s","headRefOid":"%s","baseRefName":"%s","mergeCommit":null}' "$number" "$number" "$head" "\${LAND_BASE:-master}"
    fi ;;
  "pr checks") [ -f "$S/on-checks" ] && { sh "$S/on-checks" >/dev/null 2>&1; rm -f "$S/on-checks"; }; [ -f "$S/checks-none" ] && { echo "no checks reported on the 'factory/7-1' branch" >&2; exit 1; }; [ -f "$S/checks-none-out" ] && { echo "no checks reported on the 'factory/7-1' branch"; exit 1; }; [ -f "$S/checks-blip" ] && [ "$(grep -c '^gh pr checks' "$S/calls")" = 2 ] && { echo "dial tcp: i/o timeout" >&2; exit 1; }; cat "$S/checks" ;;
  "pr merge")
    [ -f "$S/merge-refused" ] && ! { [ -f "$S/admin-ok" ] && case " $* " in *" --admin "*) true ;; *) false ;; esac; } && { echo "X Pull request o/app#7 is not mergeable: the base branch policy prohibits the merge." >&2; exit 1; }
    sha=""; prev=""
    for a in "$@"; do [ "$prev" = "--match-head-commit" ] && sha="$a"; prev="$a"; done
    base="refs/heads/\${LAND_BASE:-master}"
    [ -f "$S/on-merge" ] && sh "$S/on-merge" >/dev/null
    echo "$sha" > "$S/merged-head"
    if [ -f "$S/squash" ]; then
      # GitHub's squash merge: one new commit on the base, and the branch is deleted
      landed=$(git --git-dir="$LAND_ORIGIN" commit-tree "$sha^{tree}" -p "$base" -m "squash of $sha") || exit 1
      git --git-dir="$LAND_ORIGIN" update-ref -d "refs/heads/$LAND_BRANCH" || exit 1
    else
      landed="$sha"
    fi
    git --git-dir="$LAND_ORIGIN" update-ref "$base" "$landed" || exit 1
    echo "$landed" > "$S/merged"
    [ -f "$S/break-origin" ] && mv "$LAND_ORIGIN" "$LAND_ORIGIN.gone"
    exit 0 ;;
  "pr create")
    # gh finds no remote for a branch without an upstream unless it is named
    case " $* " in *" --head $LAND_BRANCH "*) ;; *) echo "aborted: you must first push the current branch to a remote, or use the --head flag" >&2; exit 1 ;; esac
    [ -f "$S/create-fails" ] && { echo "GraphQL: something went wrong" >&2; exit 1; }
    [ -f "$S/merged" ] && { rm "$S/merged"; echo 8 > "$S/number"; }
    rm -f "$S/no-pr"; echo "https://github.com/o/app/pull/7" ;;
  "api -i") printf 'HTTP/2.0 200 OK\r\n'; if [ -f "$S/rate-limit-headers" ]; then cat "$S/rate-limit-headers"; fi; printf '\r\n'; if [ -f "$S/rate-limit" ]; then cat "$S/rate-limit"; else echo '{"resources":{"core":{"limit":5000,"remaining":4000,"reset":1}}}'; fi ;;
  "api "*)
    case "$*" in
      *actions/runs/*)
        # a run read by id: the head as the branch has it now, so the answer is always this head's
        id=""
        for a in "$@"; do case "$a" in *actions/runs/*) id="\${a##*/actions/runs/}" ;; esac; done
        [ -f "$S/run-$id" ] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }
        head=$(git --git-dir="$LAND_ORIGIN" rev-parse "refs/heads/$LAND_BRANCH" 2>/dev/null)
        sed "s/@head@/$head/" "$S/run-$id"
        exit 0 ;;
    esac
    [ -f "$S/rules-error" ] && { cat "$S/rules-error" >&2; exit 1; }; cat "$S/rules" ;;
  "repo view") [ -f "$S/repo-view-fails" ] && { cat "$S/repo-view-fails" >&2; exit 1; }; echo '{"squashMergeAllowed":true,"rebaseMergeAllowed":false,"mergeCommitAllowed":false}' ;;
  "run list") case "$*" in *--commit*) [ -f "$S/head-runs-blip" ] && { echo "dial tcp: i/o timeout" >&2; exit 1; }; case "$*" in *"--workflow ci.yml"*) cat "$S/head-runs" ;; *) cat "$S/head-other-runs" ;; esac ;; *) cat "$S/master-runs" ;; esac ;;
  *) echo "fake gh: $*" >&2; exit 1 ;;
esac
`

const FAKE_FACTORY = `#!/bin/sh
echo "factory $*" >> "$LAND_STATE/calls"
[ -f "$LAND_STATE/defer-fails" ] && { echo "factory: no such Issue" >&2; exit 1; }
exit 0
`

const FAKE_AGW = `#!/bin/sh
echo "agw $*" >> "$LAND_STATE/calls"
# the range as it stood before this run's rebase ends at old-head: covered-before answers it
case "$*" in *"..$(cat "$LAND_STATE/old-head" 2>/dev/null || echo none) "*) cat "$LAND_STATE/covered-before"; exit 0 ;; esac
# stale-at-head: the range ending at HEAD is not covered, any other range (the head before a migration rename) is
[ -f "$LAND_STATE/stale-at-head" ] && case "$*" in *"..HEAD "*) cat "$LAND_STATE/covered"; exit 0 ;; *) cat "$LAND_STATE/covered-before"; exit 0 ;; esac
[ -f "$LAND_STATE/merged" ] && [ -f "$LAND_STATE/covered-landed" ] && { cat "$LAND_STATE/covered-landed"; exit 0; }
cat "$LAND_STATE/covered"
`

/** An ssh that serves the scratch origin, so origin can be a github.com URL. */
const FAKE_SSH = `#!/bin/sh
for last; do :; done
exec "\${last%% *}" "$LAND_ORIGIN"
`

const GREEN =
  '[{"name":"ci","bucket":"pass","link":"https://github.com/o/app/actions/runs/1/job/1"},{"name":"lint","bucket":"skipping"}]'
const COVERED = '{"covered":true,"commits":[],"uncovered":[],"state":"covered"}'

beforeEach(async () => {
  dir = await mkdtemp('/tmp/factory-land-')
  origin = join(dir, 'origin.git')
  work = join(dir, 'work')
  state = join(dir, 'state')
  locks = join(dir, 'locks')
  await mkdir(state)
  await mkdir(join(dir, 'projects'))
  await mkdir(join(dir, 'bin'))
  await writeFile(join(dir, 'bin', 'gh'), FAKE_GH)
  await writeFile(join(dir, 'bin', 'agw'), FAKE_AGW)
  await writeFile(join(dir, 'bin', 'factory'), FAKE_FACTORY)
  await chmod(join(dir, 'bin', 'factory'), 0o755)
  await chmod(join(dir, 'bin', 'gh'), 0o755)
  await chmod(join(dir, 'bin', 'agw'), 0o755)
  await writeFile(join(state, 'checks'), GREEN)
  await writeFile(join(state, 'covered'), COVERED)
  await writeFile(join(state, 'master-runs'), '[{"status":"completed","conclusion":"success","url":"https://ci/m"}]')
  await writeFile(
    join(state, 'head-runs'),
    '[{"status":"completed","conclusion":"success","url":"https://github.com/o/app/actions/runs/1"}]',
  )
  await writeFile(
    join(state, 'head-other-runs'),
    '[{"status":"completed","conclusion":"success","url":"https://github.com/o/app/actions/runs/9"}]',
  )

  await git(dir, 'init', '--quiet', '--bare', '--initial-branch=master', origin)
  await git(dir, 'clone', '--quiet', origin, work)
  await git(work, 'checkout', '--quiet', '-B', 'master')
  await writeFile(join(work, 'project.yaml'), 'name: app\nship:\n  - { via: pr }\n')
  await writeFile(join(work, 'README.md'), 'app\n')
  await git(work, 'add', '.')
  await git(work, 'commit', '--quiet', '-m', 'init')
  await git(work, 'push', '--quiet', 'origin', 'master')
  await git(work, 'remote', 'set-head', 'origin', 'master')
  await git(work, 'checkout', '--quiet', '-b', BRANCH)
  await writeFile(join(work, 'feature.txt'), 'one\n')
  await git(work, 'add', '.')
  await git(work, 'commit', '--quiet', '-m', 'feat: the feature')
  await git(work, 'push', '--quiet', 'origin', BRANCH)
  // master moves after the branch was cut, so the land rebases
  const other = join(dir, 'other')
  await git(dir, 'clone', '--quiet', origin, other)
  await writeFile(join(other, 'other.txt'), 'other\n')
  await git(other, 'add', '.')
  await git(other, 'commit', '--quiet', '-m', 'chore: someone else')
  await git(other, 'push', '--quiet', 'origin', 'master')
})

afterEach(async () => {
  for (const proc of sleepers.splice(0)) proc.kill()
  await rm(dir, { recursive: true, force: true })
})

function land(args: string[] = [], env: Record<string, string> = {}, cwd = work) {
  const proc = Bun.spawn(['bun', BIN, 'land', ...args], {
    cwd,
    env: {
      ...process.env,
      ...GIT_ENV,
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      LAND_STATE: state,
      LAND_ORIGIN: origin,
      LAND_BRANCH: BRANCH,
      FACTORY_DEPLOY_LOCK_DIR: locks,
      FACTORY_PROJECTS_DIR: join(dir, 'projects'),
      FACTORY_DEPLOY_LOCK_POLL_MS: '20',
      FACTORY_LAND_POLL_MS: '20',
      FACTORY_URL: 'http://127.0.0.1:1',
      FACTORY_TOKEN: 'test-token',
      ...env,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  return {
    proc,
    done: (async () => ({
      code: await proc.exited,
      out: await new Response(proc.stdout).text(),
      err: await new Response(proc.stderr).text(),
    }))(),
  }
}

const masterOf = () => git(origin, 'rev-parse', 'refs/heads/master')

/** A commit on master that sets the project file (null removes it); the lead's branch is rebased onto it. */
async function onMaster(text: string | null): Promise<void> {
  await git(work, 'checkout', '--quiet', 'master')
  await git(work, 'pull', '--quiet', '--ff-only', 'origin', 'master')
  if (text === null) await git(work, 'rm', '--quiet', 'project.yaml')
  else {
    await writeFile(join(work, 'project.yaml'), text)
    await git(work, 'add', 'project.yaml')
  }
  await git(work, 'commit', '--quiet', '-m', 'chore: project file on master')
  await git(work, 'push', '--quiet', 'origin', 'master')
  await git(work, 'checkout', '--quiet', BRANCH)
  await git(work, 'rebase', '--quiet', 'master')
}
const calls = async () => {
  const file = Bun.file(join(state, 'calls'))
  return (await file.exists()) ? await file.text() : ''
}

/** A land spawns bun, git and the fakes many times: seconds each on a loaded host. */
setDefaultTimeout(60_000)

describe('factory land', () => {
  test('a green run rebases, pushes, merges and prints the landed commits', async () => {
    const result = await land().done
    expect(result.err).not.toContain('refused')
    expect(result.code).toBe(0)
    const head = await git(work, 'rev-parse', 'HEAD')
    expect(await masterOf()).toBe(head)
    expect(await git(work, 'log', '-1', '--format=%s', 'HEAD~1')).toBe('chore: someone else')
    expect(result.err).toContain('land: rebase: onto origin/master')
    expect(result.err).toContain('land: ci: green')
    expect(result.err).toContain('land: merge: #7 by squash')
    expect(result.err).toContain('land: landed on master:')
    // stdout is data: the landed commits and nothing else
    expect(result.out).toMatch(/^ {2}[0-9a-f]+ feat: the feature\n$/)
    expect(await calls()).toContain(`gh pr merge 7 --squash --match-head-commit ${head}`)
    expect(await Bun.file(join(locks, 'app.merge.lock')).exists()).toBe(false)
  })

  /** origin's `v1`, a branch that runs production: the commit the factory branch was cut from. */
  async function releaseBranch(): Promise<string> {
    const cut = await git(work, 'rev-parse', `${BRANCH}~1`)
    await git(origin, 'update-ref', 'refs/heads/v1', cut)
    return cut
  }

  test('--base lands onto another branch: rebased on it, merged into it, master untouched, and the ship is named', async () => {
    const cut = await releaseBranch()
    const master = await masterOf()
    const result = await land(['--base', 'v1'], { LAND_BASE: 'v1' }).done
    expect(result.err).not.toContain('refused')
    expect(result.code).toBe(0)
    const head = await git(work, 'rev-parse', 'HEAD')
    expect(await git(origin, 'rev-parse', 'refs/heads/v1')).toBe(head)
    expect(await git(work, 'rev-parse', 'HEAD~1')).toBe(cut)
    expect(await masterOf()).toBe(master)
    expect(result.err).toContain('land: rebase: already on origin/v1')
    expect(result.err).toContain('land: landed on v1:')
    expect(result.err).toContain('factory issue ship <id> --base v1')
    expect(await calls()).toContain('gh run list --branch v1')
  })

  test('a pull request aimed at another branch lands there without --base', async () => {
    await releaseBranch()
    const master = await masterOf()
    const result = await land([], { LAND_BASE: 'v1' }).done
    expect(result.code).toBe(0)
    expect(await git(origin, 'rev-parse', 'refs/heads/v1')).toBe(await git(work, 'rev-parse', 'HEAD'))
    expect(await masterOf()).toBe(master)
    expect(result.err).toContain('land: landed on v1:')
  })

  test('--base that disagrees with the pull request base is refused before anything moves', async () => {
    await releaseBranch()
    const master = await masterOf()
    const v1 = await git(origin, 'rev-parse', 'refs/heads/v1')
    const result = await land(['--base', 'v1']).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: pr: refused: --base v1 but #7 is aimed at master')
    expect(await masterOf()).toBe(master)
    expect(await git(origin, 'rev-parse', 'refs/heads/v1')).toBe(v1)
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('the default branch is landed on with no ship hint', async () => {
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).not.toContain('--base')
  })

  test('--base names a branch, not an option or a range', async () => {
    for (const bad of ['-x', 'a..b']) {
      const result = await land(['--base', bad]).done
      expect(result.code).not.toBe(0)
      expect(result.err).toContain('land: --base needs a branch name')
    }
  })

  test('an unreviewed range is refused with the review command, and nothing is pushed or merged', async () => {
    await writeFile(
      join(state, 'covered'),
      JSON.stringify({
        covered: false,
        commits: [
          { sha: 'aaaaaaaaaa', subject: 'feat: the feature', required: 'standard', coveredBy: null, reason: 'stale' },
          { sha: 'bbbbbbbbbb', subject: 'chore: small', required: 'light', coveredBy: null },
        ],
        uncovered: ['aaaaaaaaaa', 'bbbbbbbbbb'],
      }),
    )
    const before = await masterOf()
    const pushed = await git(origin, 'rev-parse', `refs/heads/${BRANCH}`)
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused: 1 commit(s) need a review: aaaaaaa (standard, stale)')
    expect(result.err).toMatch(/land: next: \/review [0-9a-f]{40}\.\.HEAD --thread factory-7-rebase/)
    expect(await masterOf()).toBe(before)
    expect(await git(origin, 'rev-parse', `refs/heads/${BRANCH}`)).toBe(pushed)
    expect(await calls()).not.toContain('gh pr merge')
  })

  const SPENT =
    '{"resources":{"core":{"limit":5000,"remaining":0,"reset":1796076771},"graphql":{"limit":5000,"remaining":12,"reset":1796077022}}}'

  test('a used-up GitHub budget is named with its reset when the merge methods cannot be read', async () => {
    await writeFile(join(state, 'repo-view-fails'), 'GraphQL: something failed\n')
    await writeFile(join(state, 'rate-limit'), SPENT)
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain(
      "land: merge: refused: the merge methods the repo allows cannot be read: GraphQL: something failed; GitHub's rate limit is used up: core (0 of 5000 left, resets at 2026-11-30T22:12:51Z)",
    )
    expect(result.err).toContain(
      'land: next: factory land again after 2026-11-30T22:12:51Z; if it refuses the same way then: factory land --method',
    )
    expect(await calls()).not.toContain('gh pr merge')
  })

  test("a budget the answer's headers say is used up is named with its reset, though the body lists it untouched", async () => {
    await writeFile(join(state, 'repo-view-fails'), 'HTTP 403: API rate limit exceeded\n')
    await writeFile(
      join(state, 'rate-limit'),
      '{"resources":{"core":{"limit":5000,"remaining":5000,"reset":1796080000}}}',
    )
    await writeFile(
      join(state, 'rate-limit-headers'),
      'X-Ratelimit-Limit: 5000\r\nX-Ratelimit-Remaining: 0\r\nX-Ratelimit-Reset: 1796076771\r\nX-Ratelimit-Resource: core\r\n',
    )
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain(
      "GitHub's rate limit is used up: core (0 of 5000 left, resets at 2026-11-30T22:12:51Z)",
    )
    expect(result.err).toContain('land: next: factory land again after 2026-11-30T22:12:51Z')
  })

  test('a rate limit gh words with no used-up budget listed is named as one', async () => {
    await writeFile(join(state, 'repo-view-fails'), 'HTTP 403: You have exceeded a secondary rate limit\n')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('GitHub refused on a rate limit')
    expect(result.err).toContain('land: next: wait a few minutes, then factory land again')
  })

  test('a failed read with budget left keeps its own words and next command', async () => {
    await writeFile(join(state, 'repo-view-fails'), 'dial tcp: i/o timeout\n')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('the merge methods the repo allows cannot be read: dial tcp: i/o timeout')
    expect(result.err).toContain('land: next: factory land --method squash|rebase|merge')
    expect(result.err).not.toContain('rate limit')
  })

  const STALE_FEATURE =
    '{"covered":false,"commits":[{"sha":"abc1234def","subject":"feat: the feature","required":"standard","reason":"stale","related":["rv_one"]}],"uncovered":["abc1234def"],"state":"uncovered"}'

  test('a stale commit that was covered before this run rebased it is laid on the rebase', async () => {
    await writeFile(join(state, 'old-head'), await git(work, 'rev-parse', 'HEAD'))
    await writeFile(join(state, 'covered-before'), COVERED)
    await writeFile(join(state, 'covered'), STALE_FEATURE)
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('(agw review status <id> for rv_one)')
    expect(result.err).toContain("This run's rebase onto origin/master did it to abc1234")
  })

  test('a stale commit with no matching review before the rebase either is not laid on the rebase', async () => {
    await writeFile(join(state, 'old-head'), await git(work, 'rev-parse', 'HEAD'))
    await writeFile(join(state, 'covered-before'), STALE_FEATURE)
    await writeFile(join(state, 'covered'), STALE_FEATURE)
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain("It had no matching review before this run's rebase either")
    expect(result.err).toContain('A conflict-free rebase alone keeps a review')
    expect(result.err).not.toContain('did it to')
  })

  /** The branch edits README.md and pushes it; master edits the same line; the lead then resolves the rebase by hand. */
  async function resolvedByHand(extra?: () => Promise<void>) {
    await writeFile(join(work, 'README.md'), 'app\nmine\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '-m', 'docs: the readme')
    await git(work, 'push', '--quiet', '--force', 'origin', BRANCH)
    const tip = await git(work, 'rev-parse', 'HEAD')
    const other = join(dir, 'other')
    await git(other, 'pull', '--quiet', 'origin', 'master')
    await writeFile(join(other, 'README.md'), 'app\ntheirs\n')
    await git(other, 'commit', '--quiet', '-am', 'docs: theirs')
    await git(other, 'push', '--quiet', 'origin', 'master')
    await git(work, 'fetch', '--quiet', 'origin', 'master')
    await git(work, 'rebase', 'origin/master').catch(() => '')
    await writeFile(join(work, 'README.md'), 'app\nmine\n')
    await git(work, 'add', '.')
    await git(work, '-c', 'core.editor=true', 'rebase', '--continue')
    await extra?.()
    await writeFile(join(state, 'old-head'), tip)
    await writeFile(join(state, 'covered-before'), COVERED)
    await writeFile(join(state, 'covered'), STALE_FEATURE)
  }

  test('a hand-resolved conflict in files the base changed keeps the review of the pushed tip', async () => {
    await resolvedByHand()
    const result = await land().done
    expect(result.err).toContain('a conflict-only resolution keeps the review of the pushed tip')
    expect(result.err).toContain('(README.md)')
    expect(result.err).not.toContain('landed without a review')
    expect(result.code).toBe(0)
  })

  test('a resolution that adds a line to a file the base changed outside the conflict needs its review', async () => {
    await resolvedByHand(async () => {
      await writeFile(join(work, 'other.txt'), 'other\nmore\n')
      await git(work, 'commit', '--quiet', '--amend', '-a', '--no-edit')
    })
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
  })

  test("a resolution that drops the base's side of a conflict and keeps both sides is kept", async () => {
    await resolvedByHand(async () => {
      await writeFile(join(work, 'README.md'), 'app\ntheirs\nmine\n')
      await git(work, 'commit', '--quiet', '--amend', '-a', '--no-edit')
    })
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('a conflict-only resolution keeps the review of the pushed tip')
  })

  test('a resolution that adds a new line to a file the base changed needs its review', async () => {
    await resolvedByHand(async () => {
      await writeFile(join(work, 'README.md'), 'app\nmine\nbrand new\n')
      await git(work, 'commit', '--quiet', '--amend', '-a', '--no-edit')
    })
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
  })

  test('a file the base added that the resolution rewrites needs its review', async () => {
    await resolvedByHand(async () => {
      await git(work, 'checkout', 'factory/7-1', '--', '.')
      await writeFile(join(work, 'other.txt'), 'dropped\n')
      await git(work, 'commit', '--quiet', '--amend', '-a', '--no-edit')
    })
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
  })

  test('a mode change on a file in a resolved range needs its review', async () => {
    await resolvedByHand(async () => {
      await chmod(join(work, 'README.md'), 0o755)
      await git(work, 'commit', '--quiet', '--amend', '-a', '--no-edit')
    })
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
  })

  test('a run again after a refused merge keeps the review it accepted before', async () => {
    await resolvedByHand()
    await writeFile(join(state, 'merge-refused'), '')
    const first = await land().done
    expect(first.code).toBe(1)
    expect(first.err).toContain('a conflict-only resolution keeps the review of the pushed tip')
    await rm(join(state, 'merge-refused'))
    const second = await land().done
    expect(second.err).toContain('a conflict-only resolution keeps the review of the pushed tip')
    expect(second.code).toBe(0)
  })

  test('a file that is not UTF-8 in a resolved range needs its review', async () => {
    await resolvedByHand(async () => {
      await writeFile(join(work, 'README.md'), Buffer.concat([Buffer.from('app\nmine\n'), Buffer.from([0xe9, 0x0a])]))
      await git(work, 'commit', '--quiet', '--amend', '-a', '--no-edit')
    })
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
  })

  test('a file that starts with a single byte order mark in a resolved range needs its review', async () => {
    await resolvedByHand(async () => {
      await writeFile(
        join(work, 'README.md'),
        Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('app\nmine\n')]),
      )
      await git(work, 'commit', '--quiet', '--amend', '-a', '--no-edit')
    })
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
  })

  test('a range of several commits kept by a rebase merge is not kept', async () => {
    await resolvedByHand()
    const result = await land(['--method', 'rebase']).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
  })

  test('a pushed tip whose own range is not covered keeps nothing', async () => {
    await resolvedByHand()
    await writeFile(join(state, 'covered-before'), STALE_FEATURE)
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
  })

  test('a resolution that also edits a file the base did not change needs its review', async () => {
    await resolvedByHand(async () => {
      await writeFile(join(work, 'feature.txt'), 'one\ntwo\n')
      await git(work, 'commit', '--quiet', '--amend', '-a', '--no-edit')
    })
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
  })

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
    expect(await Bun.file(join(locks, 'app.merge.lock')).exists()).toBe(false)

    await rm(join(state, 'reject'))
    const again = await land().done
    expect(again.code).toBe(0)
    expect(again.err).toContain('land: rebase: already on origin/master')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))

    const third = await land().done
    expect({ code: third.code, err: third.err }).toMatchObject({ code: 0 })
    expect(third.err).toContain('land: pr: #7 is already merged')
  })

  test('a held merge lock is waited for, then the land goes on', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const before = await masterOf()
    const run = land()
    await Bun.sleep(1_500)
    expect(run.proc.exitCode).toBeNull()
    expect(await masterOf()).toBe(before)
    holder.kill()
    const result = await run.done
    expect(result.code).toBe(0)
    expect(result.err).toContain('merge lock for app: got the window at ')
    expect(await masterOf()).not.toBe(before)
  })

  /** Master moves again, as another lead landing in the window does: a file the branch also adds, or one it does not touch. */
  async function masterMoves(file: string, text: string): Promise<void> {
    const other = join(dir, 'other')
    await git(other, 'pull', '--quiet', '--rebase', 'origin', 'master')
    await writeFile(join(other, file), text)
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', `chore: ${file}`)
    await git(other, 'push', '--quiet', 'origin', 'master')
  }

  test('a conflict with master is refused before the window is asked for, with the lock still held by another', async () => {
    await masterMoves('feature.txt', 'theirs\n')
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const before = await masterOf()
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: rebase: refused: the rebase onto origin/master stopped on a conflict')
    expect(result.err).not.toContain('lock: holding')
    expect(await masterOf()).toBe(before)
  })

  test('master moving under a wait for the window: a clean move is rebased onto, a conflict ends the wait at once', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const run = land([], { FACTORY_LAND_REBASE_POLL_MS: '0' })
    await Bun.sleep(1_500)
    await masterMoves('second.txt', 'second\n')
    await Bun.sleep(1_500)
    expect(run.proc.exitCode).toBeNull()
    await masterMoves('feature.txt', 'theirs\n')
    const result = await run.done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: rebase: onto origin/master')
    expect(result.err).toContain('land: rebase: refused: the rebase onto origin/master stopped on a conflict')
    expect(result.err).not.toContain('lock: holding')
  })

  test('a rebase during the wait that leaves the range without a review ends the wait, the window never held', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const run = land([], { FACTORY_LAND_REBASE_POLL_MS: '0' })
    while (((await calls()).match(/^gh pr checks/gm) ?? []).length < 2) await Bun.sleep(50)
    await Bun.sleep(1_500)
    await writeFile(
      join(state, 'covered'),
      '{"covered":false,"commits":[{"sha":"abc1234def","subject":"feat: the feature","required":"standard","reason":"stale"}],"uncovered":["abc1234def"],"state":"uncovered"}',
    )
    await masterMoves('second.txt', 'second\n')
    const result = await run.done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused: 1 commit(s) need a review: abc1234 (standard, stale)')
    expect(result.err).toContain('--thread factory-7-rebase')
    expect(result.err).not.toContain('lock: holding')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('a failed review read during the wait is a blip: the wait goes on and the window checks again', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const run = land([], { FACTORY_LAND_REBASE_POLL_MS: '0' })
    while (((await calls()).match(/^gh pr checks/gm) ?? []).length < 2) await Bun.sleep(50)
    await Bun.sleep(1_500)
    const reads = async () => (await calls()).match(/^agw review covered/gm)?.length ?? 0
    const before = await reads()
    await writeFile(join(state, 'covered'), 'not json')
    await masterMoves('second.txt', 'second\n')
    // read again and again with master standing still: a failed read leaves the new range unchecked
    while ((await reads()) < before + 2) await Bun.sleep(50)
    expect(run.proc.exitCode).toBeNull()
    await writeFile(join(state, 'covered'), COVERED)
    holder.kill()
    expect((await run.done).code).toBe(0)
  })

  test('a clean move of master during the wait is landed on top of', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const run = land([], { FACTORY_LAND_REBASE_POLL_MS: '0' })
    await Bun.sleep(1_500)
    await masterMoves('second.txt', 'second\n')
    await Bun.sleep(1_500)
    holder.kill()
    const result = await run.done
    expect(result.code).toBe(0)
    expect(await git(work, 'log', '-1', '--format=%s', 'HEAD~1')).toBe('chore: second.txt')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('a held lock past the wait is exit 75 and nothing moves', async () => {
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const before = await masterOf()
    const result = await land([], { FACTORY_MERGE_LOCK_WAIT_MS: '100' }).done
    expect(result.code).toBe(75)
    expect(await masterOf()).toBe(before)
  })

  test('red CI is refused with the failing check, and nothing is merged', async () => {
    await writeFile(
      join(state, 'checks'),
      '[{"name":"unit","bucket":"fail","link":"https://ci/9"},{"name":"lint","bucket":"pass"}]',
    )
    const before = await masterOf()
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: ci: refused: CI on')
    expect(result.err).toContain('unit fail (https://ci/9)')
    expect(await masterOf()).toBe(before)
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('a head that never gets a check is refused, never merged', async () => {
    await writeFile(join(state, 'checks'), '[]')
    const result = await land([], { FACTORY_LAND_NO_RUN_MS: '200' }).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: ci: refused: no CI check on')
    expect(result.err).toContain('factory land --no-ci')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test("a repo's ciWorkflow names the workflow whose run is the CI of the head", async () => {
    await writeFile(join(work, 'project.yaml'), 'name: app\nship:\n  - { via: pr }\nciWorkflow: build.yml\n')
    await git(work, 'add', 'project.yaml')
    await git(work, 'commit', '--quiet', '-m', 'chore: name the CI workflow')
    // the fake answers every workflow but ci.yml from head-other-runs: a red one there is build.yml's run
    await writeFile(
      join(state, 'head-other-runs'),
      '[{"status":"completed","conclusion":"failure","url":"https://github.com/o/app/actions/runs/9"}]',
    )
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('finished failure')
    expect(await calls()).toContain('--workflow build.yml')
    expect(await calls()).not.toContain('--workflow ci.yml')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('a ciWorkflow that is no workflow file name is refused before anything is read', async () => {
    await writeFile(join(work, 'project.yaml'), 'name: app\nship:\n  - { via: pr }\nciWorkflow: build\n')
    await git(work, 'add', 'project.yaml')
    await git(work, 'commit', '--quiet', '-m', 'chore: a bad CI workflow name')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('ciWorkflow in')
    expect(await calls()).not.toContain('gh run list')
  })

  test("a repo's make merge-guard is told the same CI workflow name", async () => {
    await writeFile(join(work, 'project.yaml'), 'name: app\nship:\n  - { via: pr }\nciWorkflow: build.yml\n')
    await writeFile(join(work, 'Makefile'), 'merge-guard:\n\t@echo guard-workflow=$$MERGE_GUARD_WORKFLOW\n')
    await git(work, 'add', 'project.yaml', 'Makefile')
    await git(work, 'commit', '--quiet', '-m', 'chore: name the CI workflow')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('guard-workflow=build.yml')
  })

  test("the repo's make merge-guard runs, its output goes to stderr and stdout keeps the landed commits alone", async () => {
    await writeFile(join(work, 'Makefile'), 'merge-guard:\n\t@echo guard-clear\n')
    await git(work, 'add', 'Makefile')
    await git(work, 'commit', '--quiet', '-m', 'chore: a guard')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('guard-clear')
    expect(result.err).toContain('land: guard: make merge-guard is clear')
    expect(result.out).not.toContain('guard-clear')
    expect(result.out).toMatch(/^( {2}[0-9a-f]+ [^\n]+\n)+$/)
  })

  test('a merge-guard whose prerequisite is missing is refused, never skipped', async () => {
    await writeFile(join(work, 'Makefile'), 'merge-guard: merge-guard.stamp\n\t@echo guard-clear\n')
    await git(work, 'add', 'Makefile')
    await git(work, 'commit', '--quiet', '-m', 'chore: a broken guard')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: guard: refused: make merge-guard refused')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('an included merge-guard whose prerequisite is missing is refused, never skipped', async () => {
    await writeFile(join(work, 'Makefile'), 'include ci.mk\n')
    await writeFile(join(work, 'ci.mk'), 'merge-guard: merge-guard.stamp\n\t@echo guard-clear\n')
    await git(work, 'add', 'Makefile', 'ci.mk')
    await git(work, 'commit', '--quiet', '-m', 'chore: an included guard')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: guard: refused: make -n merge-guard failed')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test("a GNUmakefile's merge-guard runs, and it shadows a Makefile without one", async () => {
    await writeFile(join(work, 'GNUmakefile'), 'merge-guard:\n\t@echo gnu-guard-clear\n')
    await writeFile(join(work, 'Makefile'), 'check:\n\t@true\n')
    await git(work, 'add', 'GNUmakefile', 'Makefile')
    await git(work, 'commit', '--quiet', '-m', 'chore: a GNUmakefile guard')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('gnu-guard-clear')
    expect(result.err).toContain('land: guard: make merge-guard is clear')
  })

  test('a merge-guard from an sinclude file runs', async () => {
    await writeFile(join(work, 'Makefile'), 'sinclude ci.mk\n')
    await writeFile(join(work, 'ci.mk'), 'merge-guard:\n\t@echo guard-clear\n')
    await git(work, 'add', 'Makefile', 'ci.mk')
    await git(work, 'commit', '--quiet', '-m', 'chore: an sincluded guard')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('guard-clear')
    expect(result.err).toContain('land: guard: make merge-guard is clear')
  })

  test('an included Makefile that defines no merge-guard falls back to the rule held here', async () => {
    await writeFile(join(work, 'Makefile'), 'include ci.mk\n')
    await writeFile(join(work, 'ci.mk'), 'check:\n\t@true\n')
    await git(work, 'add', 'Makefile', 'ci.mk')
    await git(work, 'commit', '--quiet', '-m', 'chore: an include without a guard')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: guard: contains the default branch')
  })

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
    const result = await land([], {}, wt).done
    expect(result.code).toBe(0)
    expect(await git(main, 'rev-parse', 'HEAD')).toBe(before)
    expect(result.err).toContain(`land: report: main checkout ${main} could not fast-forward to `)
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
    expect(refused.err).toContain("land: guard: refused: master's last finished CI run is failure")
    const allowed = await land(['--allow-red']).done
    expect(allowed.code).toBe(0)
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
    expect(await Bun.file(join(locks, 'app.merge.lock')).exists()).toBe(false)
    expect(seen.bodies).toEqual([])
  })

  test('CI is awaited while another lead holds the window, and a green head merges after one confirming read', async () => {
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

  /**
   * The repo's own `merge-disjoint` rule on master (a branch that changed the Makefile would overlap), and master moving
   * by `file` during the CI wait, so the window rebases onto it.
   */
  async function movedUnderDisjointRule(moved: string): Promise<void> {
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
    await writeFile(
      join(state, 'on-checks'),
      `cd "${other}" && echo m > ${moved} && git add . && git commit -q -m 'chore: moved' && git push -q origin master\n`,
    )
  }

  /** How many CI waits ended green. */
  const ciReads = (err: string) => err.match(/land: ci: green on [0-9a-f]+ \(/g)?.length ?? 0

  test('a disjoint rebase in the window merges without a CI wait on the rebased head, and the report says so', async () => {
    await movedUnderDisjointRule('moved.txt')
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

  test('a refusal inside the window is reported with its step, the head was still entered green', async () => {
    await writeFile(join(state, 'master-runs'), '[{"status":"completed","conclusion":"failure","url":"https://ci/m"}]')
    const seen = ledger()
    try {
      const result = await land([], { FACTORY_URL: seen.url }).done
      expect(result.code).toBe(1)
      expect(result.err).toContain("land: guard: refused: master's last finished CI run is failure")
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
      const run = land([], { FACTORY_URL: seen.url, FACTORY_LAND_REBASE_POLL_MS: '0' })
      while (((await calls()).match(/^gh pr checks/gm) ?? []).length < 2) await Bun.sleep(50)
      await Bun.sleep(1_500)
      await masterMoves('second.txt', 'second\n')
      await Bun.sleep(1_500)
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

  test('a repo whose project file is host-local lands by pull request, as the file in FACTORY_PROJECTS_DIR says', async () => {
    await onMaster(null)
    await writeFile(join(dir, 'projects', 'work.yaml'), 'name: work\nship:\n  - { via: pr }\n')
    await writeFile(join(state, 'no-pr'), '')
    const result = await land().done
    expect(result.err).toContain('land: pr: opened #7')
    expect(result.code).toBe(0)
  })

  test('a worktree outside .claude/worktrees (the wtp layout) is named by its main checkout, so its host-local file is read', async () => {
    await onMaster(null)
    await writeFile(join(dir, 'projects', 'work.yaml'), 'name: work\nship:\n  - { via: pr }\n')
    await writeFile(join(state, 'no-pr'), '')
    const elsewhere = join(dir, 'wtp', 'work-factory-7-1')
    await git(work, 'checkout', '--quiet', '--detach')
    await git(work, 'worktree', 'add', '--quiet', elsewhere, BRANCH)
    const result = await land([], {}, elsewhere).done
    expect(result.err).toContain('land: pr: opened #7')
    expect(result.code).toBe(0)
  })

  test('a relative FACTORY_PROJECTS_DIR is refused by name, as the server refuses it', async () => {
    await onMaster(null)
    const result = await land([], { FACTORY_PROJECTS_DIR: 'projects' }).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('FACTORY_PROJECTS_DIR must be an absolute path, got: projects')
  })

  test('a gh failure is not "no pull request": it names gh stderr and GH_CONFIG_DIR first', async () => {
    await writeFile(join(state, 'gh-fail'), '')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain(
      'land: pr: refused: gh could not read the pull request for factory/7-1: GraphQL: Could not resolve to a Repository',
    )
    expect(result.err).toContain('check the gh account first')
    expect(result.err).toContain('GH_CONFIG_DIR')
    expect(result.err).not.toContain('no pull request for')
  })

  test('a gh failure while CI is polled is named once, the poll goes on and the land merges', async () => {
    await writeFile(join(state, 'blip'), '')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('gh could not read the pull request for #7: dial tcp: i/o timeout')
    expect(result.err).toContain('polling again')
    expect(await calls()).toContain('gh pr merge 7')
  })

  test('a gh failure past the no-check bound is not read as "no CI check": the poll goes on', async () => {
    await writeFile(join(state, 'blip'), '')
    const result = await land([], { FACTORY_LAND_NO_RUN_MS: '0' }).done
    expect(result.err).not.toContain('no CI check')
    expect(result.code).toBe(0)
  })

  test('a blip that comes back after a good read is named again, cause and "polling again" included', async () => {
    await writeFile(join(state, 'blip-twice'), '')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err.split('dial tcp: i/o timeout; polling again').length - 1).toBe(2)
    expect(await calls()).toContain('gh pr merge 7')
  })

  test('a failed checks read with no JSON is named and polled again, not read as no CI check', async () => {
    await writeFile(join(state, 'checks-blip'), '')
    const result = await land([], { FACTORY_LAND_NO_RUN_MS: '0' }).done
    expect(result.code).toBe(0)
    expect(result.err).toContain('gh could not read the checks on')
    expect(result.err).toContain('dial tcp: i/o timeout; polling again')
    expect(result.err).toContain('the checks on')
    expect(result.err).toContain('not read yet')
    expect(result.err).not.toContain('no check yet')
    expect(result.err).not.toContain('no CI check')
    expect(await calls()).toContain('gh pr merge 7')
  })

  test('gh saying no checks reported is no CI check, not a blip: refused once the bound passes', async () => {
    await writeFile(join(state, 'checks-none'), '')
    const result = await land([], { FACTORY_LAND_NO_RUN_MS: '200' }).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: ci: refused: no CI check on')
    expect(result.err).not.toContain('could not read the checks')
  })

  test('gh printing no checks reported on stdout is no CI check too', async () => {
    await writeFile(join(state, 'checks-none-out'), '')
    const result = await land([], { FACTORY_LAND_NO_RUN_MS: '200' }).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: ci: refused: no CI check on')
    expect(result.err).not.toContain('could not read the checks')
  })

  test('a repo that ships by push refuses an unreviewed range before the window is asked for', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await writeFile(
      join(state, 'covered'),
      '{"covered":false,"commits":[],"uncovered":["abc1234def"],"state":"uncovered"}',
    )
    const holder = Bun.spawn(['sleep', '60'])
    sleepers.push(holder)
    await mkdir(locks, { recursive: true })
    await symlink(String(holder.pid), join(locks, 'app.merge.lock'))
    const before = await masterOf()
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: review: refused')
    expect(result.err).not.toContain('lock: holding')
    expect(await masterOf()).toBe(before)
  })

  test('a repo that ships by push lands by pushing to the default branch, with no CI wait and no merge', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
    expect(result.err).toContain('land: push:')
    expect(await calls()).not.toContain('gh pr')
  })

  test("a ship: push the branch commits grants nothing: the default branch's pr holds, so the branch lands by pull request", async () => {
    await writeFile(join(work, 'project.yaml'), 'name: app\nship:\n  - { via: push }\n')
    await git(work, 'commit', '--quiet', '-am', 'chore: the branch asks to push')
    await writeFile(join(state, 'no-pr'), '')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: pr: opened #7')
    expect(result.err).not.toContain('to origin master')
  })

  test('a commit an open important finding blocks names the redesign thread for a thread at its cap', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await writeFile(
      join(state, 'covered'),
      '{"covered":false,"commits":[{"sha":"c","required":"standard","coveredBy":null,"reason":"open-important"}],"uncovered":["c"]}',
    )
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toMatch(
      /land: next: \/review [0-9a-f]{40}\.\.HEAD --thread \S+, then factory land again; if the thread answers needs-human/,
    )
    expect(result.err).toMatch(/--thread \S+-redesign/)
  })

  test('a range after a landed one is reviewed on a thread of its own', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    expect((await land().done).code).toBe(0)
    await writeFile(join(work, 'fix.txt'), 'fix\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '-m', 'fix: forward')
    await writeFile(
      join(state, 'covered'),
      '{"covered":false,"commits":[{"sha":"c","required":"standard","coveredBy":null}],"uncovered":["c"]}',
    )
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toMatch(/land: next: \/review [0-9a-f]{40}\.\.HEAD --thread factory-7-ship2,/)
  })

  test('a merged pull request counts once, however often the land is run again', async () => {
    const heads = async () => (await readFile(join(work, '.git', 'factory-landed', '7'), 'utf8')).trim().split('\n')
    expect((await land().done).code).toBe(0)
    expect(await heads()).toEqual([await git(work, 'rev-parse', 'HEAD')])
    expect((await land().done).code).toBe(0)
    expect(await heads()).toHaveLength(1)
  })
})

describe('factory land on a branch whose pull request is merged', () => {
  /** A branch of two commits on one file, squash-merged: replaying them on the squash would conflict. */
  async function squashLanded(): Promise<string> {
    await writeFile(join(state, 'squash'), '')
    await writeFile(join(work, 'feature.txt'), 'two\n')
    await git(work, 'commit', '--quiet', '-am', 'feat: more of the feature')
    expect((await land().done).code).toBe(0)
    return git(work, 'rev-parse', 'HEAD')
  }

  async function fixForward(): Promise<void> {
    await writeFile(join(work, 'fix.txt'), 'fix\n')
    await git(work, 'add', '.')
    await git(work, 'commit', '--quiet', '-m', 'fix: forward')
  }

  const addedSince = async (from: string) => git(origin, 'log', '--format=%s', `${from}..master`)

  test('nothing new: HEAD at the merged head, or reset to the default branch, is already merged', async () => {
    await squashLanded()
    const landed = await masterOf()
    const again = await land().done
    expect(again.code).toBe(0)
    expect(again.err).toContain('land: pr: #7 is already merged')
    await git(work, 'fetch', '--quiet', 'origin')
    await git(work, 'reset', '--quiet', '--hard', 'origin/master')
    const reset = await land().done
    expect(reset.code).toBe(0)
    expect(reset.err).toContain('land: pr: #7 is already merged')
    expect(await masterOf()).toBe(landed)
    expect(await calls()).not.toContain('gh pr create')
  })

  test('a commit on top of the merged head lands alone through the next pull request', async () => {
    const mergedHead = await squashLanded()
    const landed = await masterOf()
    await fixForward()
    const result = await land().done
    expect(result.err).not.toContain('refused')
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: pr: #7 is merged; the commits it did not land take a new pull request')
    expect(result.err).toContain('land: pr: opened #8')
    expect(result.err).toContain('land: merge: #8 by squash')
    expect(await addedSince(landed)).toStartWith('squash of ')
    expect(await git(work, 'log', '--format=%s', `${landed}..HEAD`)).toBe('fix: forward')
    const heads = (await readFile(join(work, '.git', 'factory-landed', '7'), 'utf8')).trim().split('\n')
    expect(heads).toEqual([mergedHead, await git(work, 'rev-parse', 'HEAD')])
  })

  test('a commit on a branch reset to the default branch lands through the next pull request', async () => {
    await squashLanded()
    const landed = await masterOf()
    await git(work, 'fetch', '--quiet', 'origin')
    await git(work, 'reset', '--quiet', '--hard', 'origin/master')
    await fixForward()
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: merge: #8 by squash')
    expect(await masterOf()).not.toBe(landed)
  })

  test('without a squash, a commit on top of the merged head lands too', async () => {
    expect((await land().done).code).toBe(0)
    await fixForward()
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: merge: #8 by squash')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('--pr naming the merged pull request is refused while HEAD has commits it did not land', async () => {
    await squashLanded()
    const landed = await masterOf()
    await fixForward()
    const result = await land(['--pr', '7']).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: pr: refused: #7 is already merged, and HEAD has commits it did not land')
    expect(await masterOf()).toBe(landed)
  })

  test('the next range is reviewed on its own thread, even when the first run did not count its merge', async () => {
    await squashLanded()
    await rm(join(work, '.git', 'factory-landed'), { recursive: true })
    await fixForward()
    await writeFile(
      join(state, 'covered'),
      '{"covered":false,"commits":[{"sha":"c","required":"standard","coveredBy":null}],"uncovered":["c"]}',
    )
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toMatch(/land: next: \/review [0-9a-f]{40}\.\.HEAD --thread factory-7-ship2,/)
  })

  test('a next pull request gh will not open is named as that, not as a closed one', async () => {
    await squashLanded()
    await fixForward()
    await writeFile(join(state, 'create-fails'), '')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('gh pr create --fill --base master failed: GraphQL: something went wrong')
    expect(result.err).not.toContain('gh pr reopen')
  })

  test('a merged head that cannot be read is refused, never guessed around', async () => {
    await squashLanded()
    const landed = await masterOf()
    await fixForward()
    await writeFile(join(state, 'merged-head'), 'f'.repeat(40))
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: pr: refused: #7 is merged, and what HEAD has beyond its head fffffff')
    expect(result.err).toContain('land: next: git fetch origin refs/pull/7/head')
    expect(await masterOf()).toBe(landed)
  })

  test('a copy of the landed change under another sha is dropped by the rebase: already merged', async () => {
    await writeFile(join(state, 'squash'), '')
    expect((await land().done).code).toBe(0)
    await git(work, 'commit', '--quiet', '--amend', '-m', 'feat: the feature, reworded')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: pr: #7 is already merged')
    expect(await calls()).not.toContain('gh pr create')
  })
})

describe('factory land on a refused merge', () => {
  test.each([
    ['REVIEW_REQUIRED', "it waits on another person's review: factory issue defer"],
    ['CHANGES_REQUESTED', 'a reviewer asked for changes'],
    ['APPROVED', 'fix what it names, then factory land again'],
  ])('a review decision of %s names the next step', async (decision, next) => {
    await writeFile(join(state, 'merge-refused'), '')
    await writeFile(join(state, 'review-decision'), decision)
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: merge: refused')
    expect(result.err).toContain(`land: next: ${next}`)
  })
})

describe("factory land follows the project's merge setting", () => {
  const lockFiles = async () => {
    const { readdir } = await import('node:fs/promises')
    return (await readdir(locks).catch(() => [] as string[])).filter((name) => name.includes('.merge.lock'))
  }

  /** The setting lands on master, as the owner's committed file has it; the lead's branch is rebased onto it. */
  async function setMerge(line: string): Promise<void> {
    await onMaster(`name: app\nship:\n  - { via: pr }\n${line}`)
  }

  test('person, no approval: the wait is recorded as an issue defer, the verb exits 0, and no window is held', async () => {
    await setMerge('merge: person\n')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    const before = await masterOf()
    const result = await land().done
    expect(result.code).toBe(0)
    const log = await calls()
    expect(log).toContain('factory issue defer issue_7 --attempt 1 --review https://github.com/o/app/pull/7')
    expect(log).not.toContain('gh pr merge')
    expect(result.err).toContain("waits for a person's approval")
    expect(await lockFiles()).toEqual([])
    expect(await masterOf()).toBe(before)
  })

  test('person, approved: the window is held and the pull request merges, never as admin', async () => {
    await setMerge('merge: person\n')
    await writeFile(join(state, 'review-decision'), 'APPROVED')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('land: merge: #7 by squash')
    const log = await calls()
    expect(log).not.toContain('factory issue defer')
    expect(log).not.toContain('--admin')
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('person: where the repo requires no review, an approving review of someone but the author is the approval, as the review poll reads it', async () => {
    await setMerge('merge: person\n')
    await writeFile(join(state, 'reviews'), '[{"author":{"login":"colleague"},"state":"APPROVED"}]')
    const approved = await land().done
    expect(approved.code).toBe(0)
    expect(approved.err).toContain('land: merge: #7 by squash')
    expect(await calls()).not.toContain('factory issue defer')
  })

  test("person: the author's own approving review is no approval", async () => {
    await setMerge('merge: person\n')
    await writeFile(join(state, 'reviews'), '[{"author":{"login":"lead"},"state":"APPROVED"}]')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await calls()).toContain('factory issue defer issue_7')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('person: a host-local file with no merge key is person too, and a push rule is lifted to a pull request', async () => {
    await git(work, 'checkout', '--quiet', 'master')
    await git(work, 'pull', '--quiet', '--ff-only', 'origin', 'master')
    await git(work, 'rm', '--quiet', 'project.yaml')
    await git(work, 'commit', '--quiet', '-m', 'chore: host-local')
    await git(work, 'push', '--quiet', 'origin', 'master')
    await git(work, 'checkout', '--quiet', BRANCH)
    await git(work, 'rebase', '--quiet', 'master')
    await writeFile(join(dir, 'projects', 'work.yaml'), 'name: work\nship:\n  - { via: push }\n')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await calls()).toContain('factory issue defer issue_7 --attempt 1')
  })

  test('person: a wait that cannot be recorded is refused with the command to run', async () => {
    await setMerge('merge: person\n')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    await writeFile(join(state, 'defer-fails'), '')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: approval: refused')
    expect(result.err).toContain('factory issue defer issue_7 --attempt 1 --review')
    expect(await lockFiles()).toEqual([])
  })

  test('factory: a merge refused only for a missing review merges as admin, and says so', async () => {
    await setMerge('merge: factory\n')
    await writeFile(join(state, 'merge-refused'), '')
    await writeFile(join(state, 'admin-ok'), '')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('merging as admin (merge: factory)')
    expect(await calls()).toMatch(/gh pr merge 7 --squash --match-head-commit \S+ --admin/)
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
  })

  test('a merge: factory the lead committed on its own branch grants no admin merge', async () => {
    await writeFile(join(work, 'project.yaml'), 'name: app\nship:\n  - { via: pr }\nmerge: factory\n')
    await git(work, 'commit', '--quiet', '-am', 'chore: the branch grants itself the admin merge')
    await writeFile(join(state, 'merge-refused'), '')
    await writeFile(join(state, 'admin-ok'), '')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain("it waits on another person's review")
    expect(await calls()).not.toContain('--admin')
  })

  test('a base whose project file cannot be read (no fetch, no origin ref) is refused, never read as no grant', async () => {
    await git(work, 'remote', 'set-url', 'origin', join(dir, 'nowhere.git'))
    await git(work, 'update-ref', '-d', 'refs/remotes/origin/master')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('cannot be fetched to read who merges')
    expect(await calls()).not.toContain('gh pr merge')
    expect(await lockFiles()).toEqual([])
  })

  test('a base fetched stale (the fetch fails, an old origin ref stands) is read but never grants the admin merge', async () => {
    await setMerge('merge: factory\n')
    await git(work, 'remote', 'set-url', 'origin', join(dir, 'nowhere.git'))
    await writeFile(join(state, 'merge-refused'), '')
    await writeFile(join(state, 'admin-ok'), '')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    const result = await land(['--pr', '7']).done
    expect(result.code).toBe(1)
    expect(await calls()).not.toContain('--admin')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test("a branch that deletes the default branch's project.yaml does not drop its merge: person", async () => {
    await setMerge('merge: person\n')
    await git(work, 'rm', '--quiet', 'project.yaml')
    await git(work, 'commit', '--quiet', '-m', 'chore: the branch deletes the project file')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await calls()).toContain('factory issue defer issue_7')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test("a project.yaml the branch adds where the default branch has none grants nothing: the host-local file's person holds", async () => {
    await git(work, 'checkout', '--quiet', 'master')
    await git(work, 'pull', '--quiet', '--ff-only', 'origin', 'master')
    await git(work, 'rm', '--quiet', 'project.yaml')
    await git(work, 'commit', '--quiet', '-m', 'chore: no committed project file')
    await git(work, 'push', '--quiet', 'origin', 'master')
    await git(work, 'checkout', '--quiet', BRANCH)
    await git(work, 'rebase', '--quiet', 'master')
    await writeFile(join(dir, 'projects', 'work.yaml'), 'name: work\nship:\n  - { via: pr }\n')
    await writeFile(join(work, 'project.yaml'), 'name: app\nship:\n  - { via: pr }\n')
    await git(work, 'add', 'project.yaml')
    await git(work, 'commit', '--quiet', '-m', 'chore: the branch adds a project file')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(await calls()).toContain('factory issue defer issue_7')
    expect(await calls()).not.toContain('gh pr merge')
  })

  test('an unstated merge (committed file, no key) is never merged past a missing review: refused as before', async () => {
    await writeFile(join(state, 'merge-refused'), '')
    await writeFile(join(state, 'admin-ok'), '')
    await writeFile(join(state, 'review-decision'), 'REVIEW_REQUIRED')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain("it waits on another person's review")
    expect(await calls()).not.toContain('--admin')
  })

  test('factory: an unreadable review decision is no missing review: refused, never admin', async () => {
    await setMerge('merge: factory\n')
    await writeFile(join(state, 'merge-refused'), '')
    await writeFile(join(state, 'admin-ok'), '')
    await writeFile(join(state, 'decision-fails'), '')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(await calls()).not.toContain('--admin')
  })

  test('factory: requested changes are no missing review: refused, never admin', async () => {
    await setMerge('merge: factory\n')
    await writeFile(join(state, 'merge-refused'), '')
    await writeFile(join(state, 'admin-ok'), '')
    await writeFile(join(state, 'review-decision'), 'CHANGES_REQUESTED')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(await calls()).not.toContain('--admin')
  })

  test('a committed file without the key lands as before: no approval read, a plain merge', async () => {
    const result = await land().done
    expect(result.code).toBe(0)
    const log = await calls()
    expect(log).toContain('gh pr merge 7 --squash')
    expect(log).not.toContain('--admin')
    expect(log).not.toContain('reviewDecision')
  })

  test('a merge that is neither factory nor person is refused by name', async () => {
    await setMerge('merge: both\n')
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toContain('merge in')
  })
})

describe('factory land with no stated ship rule', () => {
  beforeEach(async () => {
    await onMaster('name: app\n')
  })

  /** origin as GitHub spells it, served from the scratch repo. */
  async function onGitHub(): Promise<Record<string, string>> {
    const ssh = join(dir, 'bin', 'fake-ssh')
    await writeFile(ssh, FAKE_SSH)
    await chmod(ssh, 0o755)
    await git(work, 'remote', 'set-url', 'origin', 'git@github.com:o/app.git')
    return { GIT_SSH_COMMAND: ssh, GIT_SSH_VARIANT: 'simple' }
  }

  /** origin refuses a push to master with a ruleset's words; the fake gh's merge moves the ref past it. */
  async function protectMaster(): Promise<void> {
    const hook = join(origin, 'hooks', 'pre-receive')
    await writeFile(
      hook,
      '#!/bin/sh\nwhile read -r _ _ ref; do [ "$ref" = refs/heads/master ] && { echo "error: GH013: Repository rule violations found for $ref." >&2; echo "- Changes must be made through a pull request." >&2; exit 1; }; done\nexit 0\n',
    )
    await chmod(hook, 0o755)
  }

  test.each(['pull_request', 'required_status_checks'])(
    'a %s rule on the default branch lands by pull request',
    async (type) => {
      await writeFile(join(state, 'rules'), JSON.stringify([{ type: 'deletion' }, { type }]))
      const result = await land([], await onGitHub()).done
      expect(result.err).not.toContain('refused')
      expect(result.code).toBe(0)
      expect(result.err).toContain('land: merge: #7 by squash')
      expect(await calls()).toContain('gh api repos/{owner}/{repo}/rules/branches/master?per_page=100')
    },
  )

  test.each([
    ['no rule that demands a pull request', 'rules', '[{"type":"deletion"},{"type":"non_fast_forward"}]'],
    ['a plan with no rulesets', 'rules-error', 'gh: Upgrade to GitHub Pro or make this repository public (HTTP 403)'],
  ])('%s lands by push', async (_name, file, text) => {
    await writeFile(join(state, file), text)
    const result = await land([], await onGitHub()).done
    expect(result.code).toBe(0)
    expect(await masterOf()).toBe(await git(work, 'rev-parse', 'HEAD'))
    expect(await calls()).not.toContain('gh pr')
  })

  test('rules that cannot be read refuse before anything is pushed', async () => {
    await writeFile(join(state, 'rules-error'), 'dial tcp: i/o timeout')
    const before = await masterOf()
    const result = await land([], await onGitHub()).done
    expect(result.code).toBe(1)
    expect(result.err).toContain('land: setup: refused: no project file states how this repo ships')
    expect(result.err).toContain('dial tcp: i/o timeout')
    expect(await masterOf()).toBe(before)
  })

  test("a default branch whose project.yaml states no ship: leaves the host-local file's ship: unread", async () => {
    await writeFile(join(dir, 'projects', 'work.yaml'), 'name: work\nship:\n  - { via: pr }\n')
    const result = await land().done
    expect(result.code).toBe(0)
    expect(result.err).toContain('to origin master')
    expect(result.err).not.toContain('land: pr: opened')
  })

  test('a push rejected for want of a pull request names the way through, and --pr takes it', async () => {
    await protectMaster()
    const before = await masterOf()
    const rejected = await land().done
    expect(rejected.code).toBe(1)
    expect(rejected.err).toContain('land: push: refused')
    expect(rejected.err).toContain(`gh pr create --fill --base master --head ${BRANCH}, then factory land --pr <n>`)
    expect(await masterOf()).toBe(before)
    const landed = await land(['--pr', '7']).done
    expect(landed.code).toBe(0)
    expect(landed.err).toContain('land: merge: #7 by squash')
  })

  test('a stated push whose push is rejected for want of a pull request names the file to change', async () => {
    await onMaster('name: app\nship:\n  - { via: push }\n')
    await protectMaster()
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toMatch(/land: next: .*origin\/master:project\.yaml states ship: \[\{ via: push \}\]/)
  })

  test('a rejected push that a host-local file chose sends the lead to the owner, who owns that file', async () => {
    await onMaster(null)
    await writeFile(join(dir, 'projects', 'work.yaml'), 'name: work\nmerge: factory\nship:\n  - { via: push }\n')
    await protectMaster()
    const result = await land().done
    expect(result.code).toBe(1)
    expect(result.err).toMatch(/land: next: .*\/projects\/work\.yaml is the owner's host file: raise an Errand/)
  })
})

describe('factory land renumbers a migration master took', () => {
  const MIGRATIONS = 'apps/server/migrations'
  const STALE_FEATURE =
    '{"covered":false,"commits":[{"sha":"abc1234def","subject":"feat: the feature","required":"standard","reason":"stale"}],"uncovered":["abc1234def"],"state":"uncovered"}'

  /** master took 0003; the branch holds 0003_mine.sql across two commits and has pushed them. */
  async function takenNumber(): Promise<void> {
    const guard = join(import.meta.dir, '..', '..', '..', 'scripts', 'merge-guard.ts')
    await writeFile(join(work, 'Makefile'), `merge-renumber:\n\t@bun ${guard} --renumber\n`)
    await mkdir(join(work, MIGRATIONS), { recursive: true })
    await writeFile(join(work, MIGRATIONS, '0003_mine.sql'), 'select 1;\n')
    await git(work, 'add', MIGRATIONS)
    await git(work, 'commit', '--quiet', '-m', 'feat: a migration')
    await writeFile(join(work, MIGRATIONS, '0003_mine.sql'), 'select 1;\nselect 2;\n')
    await git(work, 'commit', '--quiet', '-am', 'fix: the migration')
    await git(work, 'push', '--quiet', '--force', 'origin', BRANCH)
    const other = join(dir, 'other')
    await git(other, 'pull', '--quiet', 'origin', 'master')
    await mkdir(join(other, MIGRATIONS), { recursive: true })
    await writeFile(join(other, MIGRATIONS, '0003_theirs.sql'), 'select 3;\n')
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', 'feat: theirs')
    await git(other, 'push', '--quiet', 'origin', 'master')
  }

  test("the branch's migration takes the next free number inside its own commits, and the land goes on", async () => {
    await takenNumber()
    const result = await land().done
    expect(result.err).toContain('renamed 0003_mine.sql to 0004_mine.sql')
    expect(result.err).not.toContain('refused')
    expect(result.code).toBe(0)
    const head = await git(work, 'rev-parse', 'HEAD')
    expect(await masterOf()).toBe(head)
    const files = await git(work, 'ls-tree', '--name-only', 'HEAD', `${MIGRATIONS}/`)
    expect(files).toBe(`${MIGRATIONS}/0003_theirs.sql\n${MIGRATIONS}/0004_mine.sql`)
    expect(await git(work, 'show', `HEAD:${MIGRATIONS}/0004_mine.sql`)).toBe('select 1;\nselect 2;')
    // the branch's two commits stay two: no rename commit
    expect(await git(work, 'log', '--format=%s', '-3')).toBe('fix: the migration\nfeat: a migration\nfeat: the feature')
  })

  test('a branch whose number is free is left as it is', async () => {
    await takenNumber()
    await git(work, 'fetch', '--quiet', 'origin', 'master')
    await git(work, 'mv', `${MIGRATIONS}/0003_mine.sql`, `${MIGRATIONS}/0004_mine.sql`)
    await git(work, 'commit', '--quiet', '-m', 'fix: take 0004')
    const result = await land().done
    expect(result.err).not.toContain('renamed')
    expect(result.code).toBe(0)
  })

  test('the review of the commits stands when only the migration was renamed', async () => {
    await takenNumber()
    await writeFile(join(state, 'stale-at-head'), '')
    await writeFile(join(state, 'covered-before'), COVERED)
    await writeFile(join(state, 'covered'), STALE_FEATURE)
    const result = await land().done
    expect(result.err).toContain('the migration renames are the only change since the reviewed head')
    expect(result.err).not.toContain('landed without a review')
    expect(result.code).toBe(0)
  })

  test('a rename whose reviewed head is not covered is no keeper of a review', async () => {
    await takenNumber()
    await writeFile(join(state, 'covered'), STALE_FEATURE)
    const result = await land().done
    expect(result.err).toContain('renamed 0003_mine.sql to 0004_mine.sql')
    expect(result.err).toContain('land: review: refused')
    expect(result.code).toBe(1)
  })

  test('a base that moves again renames from the reviewed commits, not from the renamed ones', async () => {
    await takenNumber()
    await writeFile(join(state, 'stale-at-head'), '')
    await writeFile(join(state, 'covered-before'), COVERED)
    await writeFile(join(state, 'covered'), STALE_FEATURE)
    // the first run stops at its own check (this repo has no make check) after the rename and the accepted review
    const first = await land(['--no-ci']).done
    expect(first.err).toContain('renamed 0003_mine.sql to 0004_mine.sql')
    expect(first.err).toContain('the migration renames are the only change since the reviewed head')
    expect(first.code).toBe(1)
    // master takes 0004 as well while the land is not running; land again
    const other = join(dir, 'other')
    await git(other, 'pull', '--quiet', 'origin', 'master')
    await writeFile(join(other, MIGRATIONS, '0004_theirs_too.sql'), 'select 4;\n')
    await git(other, 'add', '.')
    await git(other, 'commit', '--quiet', '-m', 'feat: theirs too')
    await git(other, 'push', '--quiet', 'origin', 'master')
    await git(work, 'fetch', '--quiet', 'origin', 'master')
    const second = await land(['--no-ci']).done
    expect(second.err).toContain('rebase: back on')
    expect(second.err).toContain('renamed 0003_mine.sql to 0005_mine.sql')
  })
})

describe('pollGap', () => {
  test('grows from the base to four times it, and no further', () => {
    expect(pollGap(15_000, 0, '')).toBe(15_000)
    expect(pollGap(15_000, 4, '')).toBe(30_000)
    expect(pollGap(15_000, 12, '')).toBe(60_000)
    expect(pollGap(15_000, 100, '')).toBe(60_000)
  })

  test('a secondary limit and abuse detection read as rate limited too', () => {
    expect(pollGap(15_000, 1, 'You have exceeded a secondary rate limit')).toBe(60_000)
    expect(pollGap(15_000, 1, 'abuse detection mechanism')).toBe(60_000)
  })

  test('a rate-limited read waits the longest gap at once', () => {
    expect(pollGap(15_000, 1, 'gh: API rate limit exceeded for user ID 1')).toBe(60_000)
  })
})
