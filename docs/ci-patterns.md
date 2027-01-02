# Patterns that make checks and CI faster

What was tried on the owner's projects, what it did, and what others do. Read it before adding a step, a shard, a runner or
a cache. An entry has a figure that shows the problem, the change, and what the change did. The weekly retro keeps the page
true; an entry without a result says so.

## Find the problem first

| Question | Read |
|-|-|
| Where does a lead's time go? | `factory read throughput --format json`, `.project[]` |
| Why does a step stay on the mini? | `factory read machine-use --format json`, `miniCauses`; one step, whatever its rank: `--step "<name>"`, then `step` |
| How does each step host do? | `factory read capacity-loop` |
| Does the merge window bind? | the project page's Setup tab |

## Patterns

| Pattern | Shows as | Do | Result |
|-|-|-|-|
| Name every step | a slot label missing from `project.yaml`: basalt-ui's `build` stayed on the mini 234 times in a day. Labels of no `<project> <step>` form (`bun`, `sh`, `console shots`) were never offered a host | one label for one target, one entry for each; the factory reads any other label as the project's own step | `build` off the mini: none of 137 runs on 23 December, 36 of 78 on 25 December until 08:46. Labels without the project's name: shipped 28 December, not measured yet |
| Build the image for the machine's own processor | steps on an arm64 host run out of memory or take twice as long | name both platforms; the factory's image had amd64 only | the MacBook became useful on 2026-12-22 (#1802) |
| Let short steps pass | steps of seconds wait minutes behind long ones | a step whose usual CPU time is under 60 s takes a quick place | names with 30 to 60 CPU seconds: 45 minutes of waiting an hour before, 0 to 11 after (#1939) |
| Never slow a check down on purpose | checks at under one core on a busy host | no `taskpolicy -b` around checks or a shared compiler cache: it pins them to the slow cores | the same loop took 1.3 to 2.4 s in place of 12 to 35 s (#1937) |
| Prove a tree once | the same tree runs in the pull request, on the default branch and in the release | take the green run of the exact tree | in use: `proven-tree` and `batch-tree` in `factory land` |
| Cancel what nobody needs | runs go on after their commit has landed | cancel the runs of a head that was proven elsewhere | 38 whole runs and 1,440 runner minutes in 24 h before (#1936) |
| Confirm a red on another machine | 354 of 410 reds were red again on the mini | the other step host confirms; the mini judges only a disagreement | of 195 reds off the mini in 24 h, 110 needed no run on the mini, 69 were red there too, 16 were green (#1943) |
| Keep the workspace warm | 4 to 6 s before every step | one container for a worktree, one open connection, changed files only | in use for every admitted project (26 December): no wrong green in 1,324 step-and-tree pairs. Median time around the step: MacBook 5.3 s in place of 5.6 s (1.1 s reused, 12.5 s cold, 47 % cold), VPS 8.9 s in place of 4.0 s (2.7 s reused, 9.8 s cold, 80 % cold) |
| Split a long step that waits on itself | unit-fast: five minutes at 0.7 cores | parts on several places, dealt by recorded times | the whole suite in 208 s in place of 416 s on the MacBook; one file of 138 s with no recorded time is the floor, so record every file |
| Split the unit tests by their seconds, and the e2e suite in four | `static` waited 7.4 min at the median (18 green runs, 28 December) and `unit (2/2)` 4.4: bun cut the unit files by count, and the slow `factory land` tests sat in the first half. The slowest e2e shard of three took 9.3 min | `scripts/shard.ts` plans the unit files by seconds from one full run (`scripts/unit-shard-weights.json`), its first shard charged the checks it runs beside it; the e2e suite runs as four shards, each file in one of them | not measured yet: the slowest e2e job and the gap between `static` and `unit (2/2)` over the first 10 green pull request runs after the merge |
| Three unit jobs and six browser jobs, `static` without unit tests | last 20 green pull request runs of `ci.yml` (30 December): median 7.9 min, 48.9 job minutes, the longest wait of a job for a runner 14.5 s | `UNIT_SHARD=none` in `static`, `unit (i/3)`, `e2e (i/6)`; `static` checks the plan files with `factory plan check`, as a plan-folder change runs no unit test | not measured yet: median duration (target under 6 min), runner wait and job minutes over the first 20 green runs. Revert the change if the median wait rises by more than 60 s or the job minutes by more than 10 % |
| Stop a pull request's browser run at its first red test | A shard with a failed test ran all its other tests before the fail-fast matrix cancelled the other jobs (156 s median, 27 red runs) | Set `maxFailures` 1 when `GITHUB_EVENT_NAME` is `pull_request` | 30 December (Issue 13335), one test red on purpose: that shard's job ended after 39 s, 141 tests not run, run ended `failure` |
| Three browser workers a shard, not two (**no**) | At 2 workers, a shard used about 2.3 cores on the VPS; a hosted runner has 4 | 30 December, branches of one base commit, hosted runners: 5 runs at 2, 10 at 3 | Medians of 5 green runs each: slowest browser job 5.4 to 5.2 min, all browser jobs 26.4 to 23.8 job minutes (-10 %, under the 15 % asked). Red browser test in 4 of 10 runs at 3 (`acts.e2e.ts` long press, `artifact-marks.e2e.ts` new comment), 0 of 5 at 2. Stays 2 |
| 6 or 8 unit workers a job, not 4 (**no**) | `--parallel=4` uses about 2 cores | Vary `UNIT_PARALLEL` on unit jobs alone: 5 runs per count, same base commit | Medians at 4, 6, 8: slowest unit job 4.6, 4.5, 4.2 min; all unit jobs 11.8, 12.6, 11.4 job minutes. Under 15 %. Timing test `box/step.test.ts` (a box that stops answering) red once at 6. Stays 4 |
| Give the movable part its own step | dotfiles' Linux suites never left the mini, because the lead ran the whole check inside one held slot | start that part outside the slot, beside the rest | 76 of 79 runs in three days left the mini |
| Treat a missing tool as a wrong place | a step host without Rust gave a red that said nothing about the change | the step goes to a host that has the tool; the red does not count | in use (#1965) |
| Hold a step for the test that failed | one unrelated red on a step host kept a step on the mini for every branch: about 140 placements in 7 days | a second branch counts only when the same test failed there | since 26 December different tests on two branches hold nothing; the same test on two branches still does (16 placements in half an hour); since 27 December only within a day: real repeats came within 6.1 hours (9 of 9 in a week), a test that fails now and then after 56 to 98 (3 of 3, 19 placements in one of the hours it held) |
| Clean a step host while it works | the MacBook refused 19 steps in 40 minutes with its disk at 92 %: the cleanup waited for a moment without a step, and 20 of 22 passes found none | over the line, clean beside the running steps, and count the `node_modules` volumes | disk from 88 to 71 %, no refusal in the hours after (#2172) |
| Do not end warm places at the cleanup's own line | the disk rested at 76 %, the line for warm boxes was 75 %: 244 cold starts in a day within 30 minutes of the last step, about 20 s each | warm boxes have a higher line, and go least recently used first | shipped 26 December: of the steps that follow one of the same worktree within 3 to 30 minutes, 78 % found a warm box (338 of 435, night to 27 December), 30 % before |
| Give the compiler cache room | Rust hits 48 % with the cache full at 5 GB | a cap of 15 GB; 12 GB are used | Rust 63 %, all languages 71 % in place of 60 % |
| Let lands share a run past a release | a release waiting in basalt-ui's merge line stopped the lands behind it from sharing one CI run | the lands stack on the one before the release | lands that share a run merge in 22 to 49 s in place of 8 to 13 min; not yet seen behind a release (#1956) |
| Run only `static` for plan files | 19 commits on master in 24 hours touched only `docs/plan`, each run about 31 job minutes of the 40 runners; a red run on a Markdown file held two landings | the range since master's last judged green run (a pull request: its diff) is plan-folder files alone: the matrix is `static` alone | not measured yet: the first plan-only push's run id is in its ship note |
| Run the tests that fail most often first | basalt-ui: repo-wide sweep tests failed unit runs late, 202.3 failed slot-minutes a day | run them in the unit suite's first process (Issue 10242) | 172.4 on 28 December (target 101.2): moved |
| Give every test a timeout that holds under load | recipes and lone file runs on bun's 5 s default: dotfiles 37.1, rollhook 7.5 failed slot-minutes a day | at least 30 s in every test file, 60 s in the test target (Issues 10245, 9430) | dotfiles 29.8, rollhook 2.7 (27 and 28 December): moved |
| Limit how often a failing long suite runs locally | iris: repeated red UI-test runs, 79.3 failed slot-minutes a day | one failed run per worktree for that lane (Issue 8960) | 31.6 on 25 December: moved |
| Keep a lead's own browser run off a slow host | software-factory `e2e-files`: the amd64 step host's median run was 372 s green and 256 s red, the arm64 one's 184 and 97, the mini's 120 and 101; its 69 red runs were 355 of the 866 failed minutes of the step in the 3 days to 29 December | `sparePlatforms: [linux/amd64]` on that step: the amd64 host (the VPS) is the second choice, taken only while the mini makes the run wait, no arm64 host has room and it ends sooner there (Issue 12972); CI's `e2e` shards still run anywhere (Issue 12714) | 29 December (Issue 12972), 3 days: the VPS ran 120 `e2e-files` runs, 46 red, 128 of its 469 run minutes failed; the mini's `no_room` runs were 286 before 04:02 UTC (about 5 days, 541 min of wait) and 186 after (19 h, 406 min); the VPS had room in 8,872 of 8,879 minutes before and 1,140 of 1,140 after |
| Do not let a record file select a build | weatherorb: eight 45-minute timeouts on cold Rust builds, 59.1 failed slot-minutes a day | a gate-change record alone selects no Rust lane, and the slot is 2 h (Issue 9428) | 25.5 on 28 December, part of it from the slot change before: moved |
| Cap memory by what starts processes | a step over 2048 MiB: basalt-ui-draw 2999, rollhook 2383, basalt-native-lab 2844 | split off the test files that start a browser; `go -p=4`; `-j4` on test targets (Issues 8963, 8606, 9828) | basalt-ui-draw 1550 and rollhook 2063 MiB: moved. basalt-native-lab 3690 MiB: worse, although each capped target measured lower, so the peak of the full step is elsewhere |
| Walk every screen at two sizes per pull request, the rest nightly | software-factory: eight walks of every screen, one per size and theme, were 481 s of the e2e suite's seconds on every pull request, and the model test played 20,000 histories each time | two walks stay, six run nightly with the 20,000 histories (`nightly-wide.yml`); a pull request plays 2,000 | not measured yet |
| Stop a red run early, or order the cheap checks first | failed slot-minutes a day before the change: software-factory 50.3, free-planning-poker 21.9, basalt-native-lab 21.4, argo 34.1, basalt-ui-draw 10.4, basalt-server 6.6, dotfiles 6.9 | `--bail`, lints before builds, the doc budget first, wider test limits (Issues 8961, 8962, 9429, 8602, 8603, 8964, 8604) | 164.8, 219.4, 579.5, 149.5, 59.9, 17.4, 32.3: worse. The figure is per day and these weeks closed about 1.8 times as many Issues, so it does not show the change failed; read it per run before trying this again |
| Tune a server's memory only if it is the large part | dotfiles: tenant processes 6579 MiB, target 6144 | lower Postgres autovacuum memory (Issue 8290) | 7395 MiB on 23 December: worse. The Linux VM held about 3678 MiB of it, which this setting cannot reach |

## Why a step stays on the mini

The throughput loop (`kept_home_minutes`) names one of these entries with the step and its stored reason. "Name every step"
and "Confirm a red on another machine" above are two of them.

| Pattern | Stored reason | Do |
|-|-|-|
| Say that a step may leave | it calls make by its path on this host | declare it `remote: true` in project.yaml |
| Say which bun a step runs | it names no bun | set `packageManager` in package.json, or `bun:` on the step |
| Give the repo a project.yaml | the step belongs to no project | add project.yaml and follow the repo |
| Declare that a step needs the network | it needed the network off the mini | `needs: [network]` with `remote: true` on the step |
| Leave the tree as it was | it wrote files off the mini | a step the project did not declare `remote: true` writes no file in the worktree. Git-ignored files count too (a later step may read them, and a host returns none); only `node_modules`, `.cache`, `.turbo`, `*.tsbuildinfo` and `.eslintcache` do not. Name what must come back in `returns`, or declare the step `remote: true` |
| Be green on every step host | it was red there and green on the mini | fix what differs: image, `needs`, timing |
| Admit the repo to a step host | the project is not admitted to it | give the host's entry in `FACTORY_STEP_HOSTS` `projects` `["*"]`, or add the name to its list; a work repo is never admitted by `*` |
| Run a step from inside the worktree | the command names a program outside it (a shell or a timer around the step) | call the Make target itself, or teach the factory to read through the wrapper |

## Warm boxes after a week (2 January)

**Verdict:** A week of warm boxes did not give the mini room, so the old step path cannot go yet. Step wait on the mini was meant to halve but rose from 41 to 73 hours a day, and median step start missed its under-1 s target (MacBook 8.9 s, VPS 7.4 s). Only the MacBook's share of hours without a step met its target (14 %, under a quarter).

**What keeps the old path:** A fresh container per step still ran about 2,550 of 14,400 off-mini steps that week: 1,535 parts of the split `basalt-ui unit-fast` step (a warm box takes one run at a time), 433 on InstaBox (rented hosts get no box), 115 of ntfy-mac (not in `FACTORY_STEP_BOX_PROJECTS`) and 467 others.

Fixed on 2 January (issue 14528): a busy box now sends the caller to the next box of the worktree, ntfy-mac is on the list
(for its `site-check`; its other steps are `native: true` and take no box), and a new agent has 60 s to listen instead of
the 100 tries that ran out while it still read the tree. What stays on the old path: "Steps in a box" in operations.md.

**What limits the factory now:** The mini's processor limited the week (70 of 166 judged hours), and shutterflow's cap of agents at once limited the last 24 hours (18 of 22). The of-box plan puts whole leads on another host next if the mini gained under one core; it gained none, although steps used 2.8 cores there against 1.6 before.

Before: 19 December 07:05 to 26 December 07:05 UTC. After: the 7 days from there, boxes on for every admitted project. Only
41 hours lie between #1939 and the boxes, so most of the week before is older than #1939. "41 h" is that stretch alone
(24 December 09:00 to 26 December 02:31).

Reads: **CL** `factory read capacity-loop` (`--days 14` less `--days 7` for before), **MU** `factory read machine-use`, **TP**
`factory read throughput` (`--hours 336` less `--hours 168`), **SQL** a read-only query of `factory.step_costs`,
`slot_waits` and `host_samples`, for what no read gives with an end in the past.

| Figure | Before | After | 41 h | Read |
|-|-|-|-|-|
| Step wait a day, all hosts | 44.4 h | 91.7 h | | CL |
| Step wait a day, mini alone (target: half) | 40.9 h | 73.1 h | 31.8 h | SQL |
| Hours with no step, MacBook (target: under 25 %) | 1 of 86 (0.3 h a day) | 24 of 167, 14 % (3.4 h a day) | 1 of 40 | SQL |
| Hours with no step, VPS | 5 of 86 (1.4 h a day) | 9 of 167 (1.3 h a day) | 2 of 40 | SQL |
| Median start a step, MacBook (target: under 1 s) | 6.4 s | 8.9 s | 6.1 s | SQL, after also CL and MU |
| Median start a step, VPS | 4.7 s | 7.4 s | 6.2 s | SQL, after also CL and MU |
| Median slower than the mini, MacBook | -0.8 s | 13.4 s | -16.6 s | SQL, after also CL and MU |
| Median slower than the mini, VPS | 48.2 s | 44.6 s | 39.1 s | SQL, after also CL and MU |
| Leads running, mean | 19.2 | 20.6 | 20.9 | SQL |
| Leads' CPU on the mini, cores (per lead) | 1.42 (0.074) | 2.21 (0.107) | 2.25 (0.108) | SQL; TP agrees |
| Steps' CPU on the mini, cores (per lead) | 1.57 (0.082) | 2.76 (0.134) | 2.60 (0.124) | SQL; TP agrees |
| Issues closed an hour | 20.0 | 17.2 | 29.0 | CL |
| Minutes of memory pressure on the mini a day | 68 | 70 | | TP |

- The MacBook and the VPS became step hosts on 22 December 16:31, so their "before" counts 86 hours.
- A class CPU figure misses a process that ends between two minute samples.
- Median start after, by what the run found (SQL): a reused box 3.0 s on the MacBook and 2.7 s on the VPS, a new one 19.4 and
  10.5 s, a reinstall 8.3 and 2.8 s. 34 % of the MacBook's box runs and 51 % of the VPS's started a new box.

## Traps

- **More places do not help a full CPU.** Closed Issues an hour levelled off at about 17 from 20 leads on, up to 42 leads. The size of
  the Issues moves that level: 45 closed in one hour of 25 December with 27 leads and many small rows.
- **A faster start of leads did not help.** Three starts in two minutes in place of two was tried on 25 December and taken back.
- **A wrapped check stays home.** A lead that put `factory slot run` around `make check-fast` kept its inner steps on the mini. The inner steps leave now (#2108); run the target bare all the same.
- **Not every heavy step can move.** Of shutterflow's `check-changed`, the largest step on the mini, about 6 % could run on Linux; the rest needs a Mac.
- **Half of the CI minutes prove a branch again.** On 25 December 53 % of software-factory's pull-request job minutes went to runs after an earlier green one. Of 56 such runs read in the night after, 28 had new commits, 19 only a rebase or regenerated files, and 9 other lines without a new commit. So a cheaper proof after a rebase reaches about a third of them.
- **Idle sessions cost leads.** 23 finished planning sessions held 6.7 GB; the memory pressure cut the test slots from 14 to 5 and held the lead count at 24 with the CPU a quarter idle. Close a session when its work is saved.
- **About 50 busy sessions at once stop the factory.** The load gate holds leads and steps only: load went to 340 and closed Issues from 18 to 3 an hour. Agree on a start order and a limit first.
- **Process starts are a hint, not a cost.** Each 100 starts a second go with about 0.2 cores of kernel time on the mini. Work out the cores before filing against a suite.
- **CPU seconds do not compare across machines.** The VPS needs 3 to 4 times the mini's for the same step.
- **One hosted pool serves all public repos.** A shard added in one makes the others wait. Private repos use their own runners, so a larger GitHub plan does nothing for them. With 40 places the pool was full at some moment of nearly every hour of the night to 25 December; around 08:00 one job in ten of basalt-ui waited over 134 s.
- **Mac runners are the scarce ones.** Five iris jobs waited 36 minutes at the median on 25 December. Start a Mac job only for a change that a Mac can judge.
- **A cold install costs more than the test.** Without the shared cache it took 70 s on the MacBook, with it 0.4 s.
- **Linux stamps file times coarsely.** A second write right after a first kept the same change time 7 of 500 times on the VPS and 311 of 500 on the MacBook's Linux VM, so a test that compares file times passes on the Mac and fails on a step host.
- **A retry hides a flaky test.** Retry a lost machine, never a red test.
- **A red run is often not the branch's fault.** Of 85 red software-factory runs in the day to 27 December, 46 failed only on tests that were red on other branches too. Look for the failing test's name on other branches before changing the branch, and fix it once on master: four leads had each repaired the same test alone.
- **A test that reads the real time fails at its hour.** Browser tests that looked for "06:00" or "today" were 13 of 22 red runs in the night to 27 December: each passes all day and turns every branch red for one hour. Give the test a fixed clock. `make e2e-clock` finds the next one, once a night on master (`.github/workflows/e2e-clock.yml`).
- **An open page meets the server's next change.** A Console page of a day ago reads about 35 times in its busy minute; a storm makes over 120 (29 December). `make old-bundle` tries that build against today's server: `e2e-clock.yml` runs it as its own job once a night, not on each pull request, where a second install and build would cost every one of them.
- **A Postgres with JIT can be slow where the mini's is fast.** One search took about 1,300 ms on the hosted runner and 10 ms after `SET LOCAL jit = off` (#2314). Suspect it when only CI misses a time limit.
- **A cache key without declared inputs gives a wrong green.** Declare what a step reads only together with a check that it read nothing else.

## What others do

Read on 24 December 2026 from docs and source.

| Tool | Idea | Here |
|-|-|-|
| [Buildkite](https://buildkite.com/docs/pipelines/configure/retry) | a lost machine and a failed test are different results | taken |
| [Takt](https://takt.now/faq/) | one queue over several own machines, output resumed after a cut, sizes learned from past runs | ideas taken; weeks old, and a fresh container for every job |
| [agent-plane](https://github.com/speedshop/agent-plane) | the agent and its commands run in separate machines | the shape is taken; no release yet |
| [Nx](https://nx.dev/docs/features/ci-features/flaky-tasks) | the same input red, then green, is flaky and runs on another machine | taken for confirming a red |
| [RWX](https://www.rwx.com/docs/filtering-files) | the declared inputs are the only files a step sees | later |
| [Remote Execution API](https://github.com/bazelbuild/remote-apis) | what belongs in the key of a reusable result | later, with declared inputs |
| [BuildBuddy](https://www.buildbuddy.io/docs/rbe-platforms/) | wait half a second for a warm runner before starting a cold one | open |
| [Concourse](https://concourse-ci.org/docs/install/running-worker/) | a machine is drained before it leaves | in use on the MacBook |
| [The Tail at Scale](https://cacm.acm.org/research/the-tail-at-scale/) | a second copy of a request that takes unusually long | open: no figure asks for it |
| [Bun](https://bun.com/docs/test/parallel), [Vitest](https://vitest.dev/guide/improving-performance), [Playwright](https://playwright.dev/docs/test-sharding) | parts of a suite; Bun also by recorded times | in use for the unit tests (`scripts/shard.ts`); Playwright's own shards cut by count, so the e2e suite is planned too |

Not adopted: Bazel, Buck2, Nx, Dagger and moon want the task list moved into their own form. Nomad, Slurm and Ray are built
for more than three machines. Sharing identical runs that overlap: only 9 of 238 CPU hours in a week were repeats.

## Sources to watch

Release notes of Bun, Vitest, Playwright, Takt and GitHub Actions.

## How an entry changes

1. The throughput loop files the largest cost of a project; its Issue names the entry it uses, or the idea it tries.
2. Three days after the ship the loop reads the figure again.
3. The retro writes the result here, also when nothing moved.
