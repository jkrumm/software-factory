import { afterAll, afterEach, beforeAll, beforeEach } from 'bun:test'
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ACCEPTED_DRIFT_SUFFIX, AcceptedReview, REVIEWED_TIP_DIR } from '@software-factory/contract'

export { pollGap } from '../src/land.ts'

/**
 * `factory land` against a scratch repo: a bare origin, a clone on a factory branch, and a fake `gh` and `agw` on PATH
 * whose answers live in files of a state directory. The fake `gh pr merge` moves origin's master to the head it is given.
 */
export const BIN = join(import.meta.dir, '..', 'bin', 'factory.ts')
export const BRANCH = 'factory/7-1'

export let dir = ''
export let origin = ''
export let work = ''
export let state = ''
export let locks = ''
export const sleepers: ReturnType<typeof Bun.spawn>[] = []

const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
}

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const proc = Bun.spawn(['git', ...args], { cwd, env: { ...process.env, ...GIT_ENV }, stdout: 'pipe', stderr: 'pipe' })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  if (code !== 0) throw new Error(`git ${args.join(' ')}: ${err}`)
  return out.trim()
}

/** Writes a file and commits it on the work tree with the given subject. */
export async function commitFile(name: string, subject: string): Promise<void> {
  await writeFile(join(work, name), `${subject}\n`)
  await git(work, 'add', '.')
  await git(work, 'commit', '--quiet', '-m', subject)
}

const FAKE_GH = `#!/bin/sh
S="$LAND_STATE"
echo "gh $*" >> "$S/calls"
case "$1 $2" in
  "pr view")
    case "$*" in *author,state,headRefName*) printf '{"author":{"login":"%s"},"state":"OPEN","headRefName":"%s"}' "$(cat "$S/pr-author" 2>/dev/null || echo lead)" "$LAND_BRANCH"; exit 0 ;; esac
    case "$*" in *isCrossRepository*) if [ -f "$S/fork" ]; then echo '{"isCrossRepository":true}'; else echo '{"isCrossRepository":false}'; fi; exit 0 ;; esac
    case "$*" in *reviewDecision*) [ -f "$S/decision-fails" ] && { echo "dial tcp: i/o timeout" >&2; exit 1; }; printf '{"reviewDecision":"%s","author":{"login":"lead"},"reviews":%s}' "$(cat "$S/review-decision" 2>/dev/null)" "$(cat "$S/reviews" 2>/dev/null || echo '[]')"; exit 0 ;; esac
    [ -f "$S/no-pr" ] && { echo "no pull requests found" >&2; exit 1; }
    [ -f "$S/blip-first" ] && [ "$(grep -c '^gh pr view' "$S/calls")" = 1 ] && { echo "dial tcp: i/o timeout" >&2; exit 1; }
    [ -f "$S/unauthorized" ] && { echo "HTTP 401: Bad credentials (https://api.github.com/graphql)" >&2; exit 1; }
    [ -f "$S/blip" ] && [ "$(grep -c '^gh pr view' "$S/calls")" = 2 ] && { echo "dial tcp: i/o timeout" >&2; exit 1; }
    [ -f "$S/blip-twice" ] && case "$(grep -c '^gh pr view' "$S/calls")" in 2|4) echo "dial tcp: i/o timeout" >&2; exit 1 ;; esac
    [ -f "$S/gh-fail" ] && { echo "GraphQL: Could not resolve to a Repository with the name 'o/app'." >&2; exit 1; }
    head=$(git --git-dir="$LAND_ORIGIN" rev-parse "refs/heads/$LAND_BRANCH" 2>/dev/null)
    number=$(cat "$S/number" 2>/dev/null || echo 7)
    title=$(cat "$S/pr-title" 2>/dev/null || echo 'feat: the feature')
    if [ -f "$S/merged" ]; then
      # a merged pull request keeps the head it merged, whatever the branch does next
      printf '{"title":"%s","number":%s,"state":"MERGED","url":"https://github.com/o/app/pull/%s","headRefOid":"%s","baseRefName":"%s","mergeCommit":{"oid":"%s"},"mergedAt":"%s"}' "$title" "$number" "$number" "$(cat "$S/merged-head")" "\${LAND_BASE:-master}" "$(cat "$S/merged")" "$(cat "$S/merged-at" 2>/dev/null || date -u +%Y-%m-%dT%H:%M:%SZ)"
    else
      printf '{"title":"%s","number":%s,"state":"OPEN","url":"https://github.com/o/app/pull/%s","headRefOid":"%s","baseRefName":"%s","mergeCommit":null,"body":"%s"}' "$title" "$number" "$number" "$head" "\${LAND_BASE:-master}" "$(cat "$S/pr-body" 2>/dev/null)"
    fi ;;
  "pr checks") [ -f "$S/breaks" ] && git cat-file -e "HEAD:$(cat "$S/breaks")" 2>/dev/null && { cat "$S/red"; exit 0; }; [ -f "$S/on-checks" ] && { sh "$S/on-checks" >/dev/null 2>&1; rm -f "$S/on-checks"; }; for n in 3 4; do [ -f "$S/on-checks-$n" ] && [ "$(grep -c '^gh pr checks' "$S/calls")" = "$n" ] && { sh "$S/on-checks-$n" >/dev/null 2>&1; rm -f "$S/on-checks-$n"; }; done; [ -f "$S/checks-none" ] && { echo "no checks reported on the 'factory/7-1' branch" >&2; exit 1; }; [ -f "$S/checks-none-out" ] && { echo "no checks reported on the 'factory/7-1' branch"; exit 1; }; [ -f "$S/checks-blip" ] && [ "$(grep -c '^gh pr checks' "$S/calls")" = 2 ] && { echo "dial tcp: i/o timeout" >&2; exit 1; }; cat "$S/checks" ;;
  "pr edit")
    t=""; b=""; prev=""
    for a in "$@"; do case "$prev" in --title) t="$a" ;; --body) b="$a" ;; esac; prev="$a"; done
    printf '%s' "$t" > "$S/pr-title"; printf '%s' "$b" > "$S/pr-body"; exit 0 ;;
  "pr merge")
    [ -f "$S/merge-blip" ] && [ "$(grep -c '^gh pr merge' "$S/calls")" = 1 ] && { echo "HTTP 502: Bad Gateway (https://api.github.com/graphql)" >&2; exit 1; }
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
    elif [ -f "$S/rebase-merge" ]; then
      # GitHub's rebase merge: every commit made anew on the base, also when it already sits there
      landed=$(git --git-dir="$LAND_ORIGIN" rev-parse "$base")
      for c in $(git --git-dir="$LAND_ORIGIN" rev-list --reverse "$base..$sha"); do
        landed=$(git --git-dir="$LAND_ORIGIN" log -1 --format=%B "$c" | GIT_COMMITTER_NAME=GitHub git --git-dir="$LAND_ORIGIN" commit-tree "$c^{tree}" -p "$landed") || exit 1
      done
    else
      landed="$sha"
    fi
    git --git-dir="$LAND_ORIGIN" update-ref "$base" "$landed" || exit 1
    echo "$landed" > "$S/merged"
    [ -f "$S/after-merge" ] && sh "$S/after-merge" >/dev/null 2>&1
    [ -f "$S/break-origin" ] && mv "$LAND_ORIGIN" "$LAND_ORIGIN.gone"
    [ -f "$S/merge-504" ] && { echo "HTTP 504: 504 Gateway Timeout (https://api.github.com/graphql)" >&2; exit 1; }
    exit 0 ;;
  "pr create")
    # gh finds no remote for a branch without an upstream unless it is named
    case " $* " in *" --head $LAND_BRANCH "*) ;; *) echo "aborted: you must first push the current branch to a remote, or use the --head flag" >&2; exit 1 ;; esac
    [ -f "$S/create-fails" ] && { echo "GraphQL: something went wrong" >&2; exit 1; }
    [ -f "$S/merged" ] && { rm "$S/merged"; echo 8 > "$S/number"; }
    t=""; prev=""; for a in "$@"; do [ "$prev" = "--title" ] && t="$a"; prev="$a"; done
    [ -n "$t" ] || t=$(git --git-dir="$LAND_ORIGIN" log -1 --format=%s "refs/heads/$LAND_BRANCH")
    echo "$t" > "$S/pr-title"
    rm -f "$S/no-pr"; echo "https://github.com/o/app/pull/7" ;;
  "api -i") case "$*" in *actions/runs*) printf 'HTTP/2.0 200 OK\r\n'; cat "$S/actions-headers" 2>/dev/null; printf '\r\n{"workflow_runs":[]}\n'; exit 0 ;; esac; printf 'HTTP/2.0 200 OK\r\n'; if [ -f "$S/rate-limit-headers" ]; then cat "$S/rate-limit-headers"; fi; printf '\r\n'; if [ -f "$S/rate-limit" ]; then cat "$S/rate-limit"; else echo '{"resources":{"core":{"limit":5000,"remaining":4000,"reset":1}}}'; fi ;;
  "api "*)
    case "$*" in
      *actions/jobs/*/logs*)
        # gh refuses a log holding terminal escape sequences unless asked to print them
        case "$*" in *--allow-escape-sequences*) ;; *) if grep -q "$(printf '\\033')" "$S/job-log" 2>/dev/null; then echo "the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway" >&2; exit 1; fi ;; esac
        cat "$S/job-log" 2>/dev/null || echo "2026-01-01T00:00:00.0000000Z ##[error]Process completed with exit code 1."; exit 0 ;;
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
  "run view") cat "$S/run-jobs" ;;
  "repo view") [ -f "$S/repo-view-fails" ] && { cat "$S/repo-view-fails" >&2; exit 1; }; [ -f "$S/repo-view" ] && { cat "$S/repo-view"; exit 0; }; echo '{"squashMergeAllowed":true,"rebaseMergeAllowed":false,"mergeCommitAllowed":false}' ;;
  "run cancel") [ -f "$S/cancel-fails" ] && { echo "HTTP 409: Cannot cancel a workflow run that is completed" >&2; exit 1; }; exit 0 ;;
  "run list") case "$*" in *"--event pull_request"*) if [ -f "$S/late-runs" ] && [ -f "$S/merged" ]; then n=$(cat "$S/late-reads" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$S/late-reads"; [ "$n" -eq 1 ] && [ -f "$S/late-blip" ] && { echo "dial tcp: i/o timeout" >&2; exit 1; }; if [ "$n" -ge "$(cat "$S/late-listed-on")" ]; then cat "$S/late-runs"; elif [ -f "$S/late-first" ]; then cat "$S/late-first"; else echo '[]'; fi; elif [ -f "$S/pushed-runs" ]; then cat "$S/pushed-runs"; else echo '[]'; fi ;; *--commit*) [ -f "$S/head-runs-blip" ] && { echo "dial tcp: i/o timeout" >&2; exit 1; }; case "$*" in *"--workflow ci.yml"*) cat "$S/head-runs" ;; *) cat "$S/head-other-runs" ;; esac ;; *) cat "$S/master-runs" ;; esac ;;
  *) echo "fake gh: $*" >&2; exit 1 ;;
esac
`

const FAKE_FACTORY = `#!/bin/sh
echo "factory $*" >> "$LAND_STATE/calls"
case "$*" in "plan show"*) [ -f "$LAND_STATE/plan-show" ] && cat "$LAND_STATE/plan-show" ;; esac
case "$*" in "read test-failures"*) [ -f "$LAND_STATE/reds-hang" ] && sleep 30; [ -f "$LAND_STATE/reds-down" ] && { cat "$LAND_STATE/reds-down" >&2; exit 1; }; [ -f "$LAND_STATE/test-failures" ] && cat "$LAND_STATE/test-failures" ;; esac
case "$*" in "issue hand-over"*) [ -f "$LAND_STATE/hand-over" ] && cat "$LAND_STATE/hand-over" ;; esac
case "$*" in "issue show"*) [ -f "$LAND_STATE/issue-show-fails" ] && { echo "factory: no such Issue" >&2; exit 1; }; [ -f "$LAND_STATE/issue-show" ] && cat "$LAND_STATE/issue-show" ;; esac
case "$*" in "plan check"*) [ -f "$LAND_STATE/plan-check-fails" ] && { echo "$3:3:1: the row has no id" >&2; exit 1; } ;; esac
case "$*" in "slot run --off-mini"*) [ -f "$LAND_STATE/off-mini" ] && exec sh "$LAND_STATE/off-mini" "$@"; exit 0 ;; esac
case "$*" in "slot run"*) while [ "$1" != "--" ]; do shift; done; shift; exec "$@" ;; esac
[ -f "$LAND_STATE/defer-fails" ] && { echo "factory: no such Issue" >&2; exit 1; }
exit 0
`

const FAKE_AGW = `#!/bin/sh
echo "agw $*" >> "$LAND_STATE/calls"
[ -f "$LAND_STATE/on-covered" ] && { sh "$LAND_STATE/on-covered" >/dev/null 2>&1; rm -f "$LAND_STATE/on-covered"; }
# the range as it stood before this run's rebase ends at old-head: covered-before answers it
case "$*" in *"..$(cat "$LAND_STATE/old-head" 2>/dev/null || echo none) "*) cat "$LAND_STATE/covered-before"; exit 0 ;; esac
# stale-at-head: the range ending at HEAD is not covered, any other range (the head before a migration rename) is
[ -f "$LAND_STATE/stale-at-head" ] && case "$*" in *"..HEAD "*) cat "$LAND_STATE/covered"; exit 0 ;; *) cat "$LAND_STATE/covered-before"; exit 0 ;; esac
[ -f "$LAND_STATE/merged" ] && [ -f "$LAND_STATE/covered-landed" ] && { cat "$LAND_STATE/covered-landed"; exit 0; }
cat "$LAND_STATE/covered"
`

/** An ssh that serves the scratch origin, so origin can be a github.com URL. */
export const FAKE_SSH = `#!/bin/sh
for last; do :; done
exec "\${last%% *}" "$LAND_ORIGIN"
`

const GREEN =
  '[{"name":"ci","bucket":"pass","link":"https://github.com/o/app/actions/runs/1/job/1"},{"name":"lint","bucket":"skipping"}]'
export const COVERED = '{"covered":true,"commits":[],"uncovered":[],"state":"covered"}'

/** A commit origin has not seen: the branch's content is not the one CI was green on, so the head is proven before the line. */
export const notPushedYet = () => commitFile('more.txt', 'feat: more, not on origin yet')

/**
 * Git's detached background maintenance holds `objects/maintenance.lock` while it runs, and `copyRepos` copies the repo under it
 * (Issue 10928). Off before the first commit or push, so no lock appears while the repos are made or copied.
 */
async function noBackground(repo: string): Promise<void> {
  const settings: [string, string][] = [
    ['gc.auto', '0'],
    ['maintenance.auto', 'false'],
    ['receive.autogc', 'false'],
  ]
  for (const [key, value] of settings) await git(repo, 'config', '--local', key, value)
}

/** The scratch repo of every test as it starts: a bare origin, the lead's clone on its branch, and another clone master moved from. */
async function makeRepos(root: string): Promise<void> {
  const origin = join(root, 'origin.git')
  const work = join(root, 'work')
  await git(root, 'init', '--quiet', '--bare', '--initial-branch=master', origin)
  await noBackground(origin)
  await git(root, 'clone', '--quiet', origin, work)
  await noBackground(work)
  await git(work, 'checkout', '--quiet', '-B', 'master')
  await writeFile(join(work, 'project.yaml'), 'name: app\nship:\n  - { via: pr }\n')
  await writeFile(join(work, 'README.md'), 'app\n')
  // the check a push repo's land runs on a rebased head: it fails while the file `.fail-check` is on the head
  await writeFile(join(work, 'Makefile'), 'check:\n\t@test ! -e .fail-check\n')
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
  const other = join(root, 'other')
  await git(root, 'clone', '--quiet', origin, other)
  await noBackground(other)
  await writeFile(join(other, 'other.txt'), 'other\n')
  await git(other, 'add', '.')
  await git(other, 'commit', '--quiet', '-m', 'chore: someone else')
  await git(other, 'push', '--quiet', 'origin', 'master')
}

/** The repos of `makeRepos`, made once per file and copied before each test: 17 git commands become two config lines. */
let made = ''

async function copyRepos(): Promise<void> {
  for (const name of ['origin.git', 'work', 'other']) await cp(join(made, name), join(dir, name), { recursive: true })
  for (const clone of [work, join(dir, 'other')]) {
    const config = join(clone, '.git', 'config')
    await writeFile(config, (await readFile(config, 'utf8')).replace(join(made, 'origin.git'), origin))
  }
}

/** The scratch repo, its origin and the fakes are made before each test and removed after it. */
export function useLandWorld(): void {
  beforeAll(async () => {
    made = await mkdtemp('/tmp/factory-land-made-')
    await makeRepos(made)
  })
  afterAll(() => rm(made, { recursive: true, force: true }))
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

    await copyRepos()
  })

  afterEach(async () => {
    for (const proc of sleepers.splice(0)) proc.kill()
    await rm(dir, { recursive: true, force: true })
  })
}

export function land(args: string[] = [], env: Record<string, string> = {}, cwd = work, observeStderr = false) {
  // LAND_PRELOAD: a module the land's own process loads first, not its children
  const preload = env.LAND_PRELOAD ? ['--preload', env.LAND_PRELOAD] : []
  const proc = Bun.spawn(['bun', ...preload, BIN, 'land', ...args], {
    cwd,
    env: {
      ...process.env,
      ...GIT_ENV,
      // the land words its times in this zone; a test that quotes one words it in the same zone
      TZ: 'UTC',
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      LAND_STATE: state,
      LAND_ORIGIN: origin,
      LAND_BRANCH: BRANCH,
      FACTORY_DEPLOY_LOCK_DIR: locks,
      FACTORY_PROJECTS_DIR: join(dir, 'projects'),
      FACTORY_DEPLOY_LOCK_POLL_MS: '20',
      FACTORY_LAND_POLL_MS: '20',
      FACTORY_LAND_FETCH_PAUSE_MS: '1',
      FACTORY_LAND_LATE_RUN_MS: '300',
      FACTORY_LAND_LATE_RUN_GAP_MS: '10',
      FACTORY_URL: 'http://127.0.0.1:1',
      FACTORY_TOKEN: 'test-token',
      ...env,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const [stderr, observedStderr] = observeStderr ? proc.stderr.tee() : [proc.stderr, undefined]
  return {
    proc,
    observedStderr,
    done: (async () => ({
      code: await proc.exited,
      out: await new Response(proc.stdout).text(),
      err: await new Response(stderr).text(),
    }))(),
  }
}

/** The last review a land recorded for the ship's read. */
export async function lastAccepted(): Promise<AcceptedReview> {
  const kept = await Bun.file(join(work, '.git', REVIEWED_TIP_DIR, `7${ACCEPTED_DRIFT_SUFFIX}`)).text()
  return AcceptedReview.parse(JSON.parse(kept.trim().split('\n').at(-1) ?? ''))
}

/** The reviews the land has read so far: each one is a poll of the wait for the window that found the default branch moved. */
export const reviewReads = async (): Promise<number> => ((await calls()).match(/^agw review covered/gm) ?? []).length

/** Resolves once `ready()` holds: the waits of these tests are on what the land and the fakes did, never on a delay. */
export async function until(ready: () => Promise<boolean>): Promise<void> {
  while (!(await ready())) await Bun.sleep(20)
}

/** Resolves once the stderr of a land run started with `observeStderr` says `text`: the land is at that step. */
export async function stderrSays(run: ReturnType<typeof land>, text: string): Promise<void> {
  if (!run.observedStderr) throw new Error('stderr observation was not enabled')
  const reader = run.observedStderr.getReader()
  const decoder = new TextDecoder()
  let said = ''
  while (!said.includes(text)) {
    const chunk = await reader.read()
    if (chunk.done) throw new Error(`the land ended before it said: ${text}`)
    said += decoder.decode(chunk.value, { stream: true })
  }
  reader.releaseLock()
}

export const masterOf = () => git(origin, 'rev-parse', 'refs/heads/master')

/** A commit on master that sets the project file (null removes it); the lead's branch is rebased onto it. */
export async function onMaster(text: string | null): Promise<void> {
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
export const calls = async () => {
  const file = Bun.file(join(state, 'calls'))
  return (await file.exists()) ? await file.text() : ''
}

/** Master moves again, as another lead landing in the window does: a file the branch also adds, or one it does not touch. */
export async function masterMoves(file: string, text: string): Promise<void> {
  const other = join(dir, 'other')
  await git(other, 'pull', '--quiet', '--rebase', 'origin', 'master')
  await writeFile(join(other, file), text)
  await git(other, 'add', '.')
  await git(other, 'commit', '--quiet', '-m', `chore: ${file}`)
  await git(other, 'push', '--quiet', 'origin', 'master')
}
