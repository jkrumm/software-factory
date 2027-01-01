.DEFAULT_GOAL := help
.PHONY: help demo docs-check public-scan quick quick-steps check check-fast check-quick check-steps check-fast-steps check-static check-static-steps guide-check accounts-bundle marks-bar test test-unit test-unit-changed test-unit-changed-run test-scenarios merge-guard merge-renumber merge-regenerate merge-disjoint e2e e2e-files e2e-walks e2e-clock old-bundle shot fmt deploy rollback verify issue-rows-check version drill drill-setup host-drill hygiene-tools

help:
	@echo "make check   install, format, lint, shellcheck, bun check, Console bun check, tokens, artifact templates and InfoHint definitions, e2e bun check, dead code the change introduces (fallow audit), boundaries, per-row zod schemas, retired words, state words on screens, public scan, generated blocks of docs/language.md, generated CLI, tests, scenarios, Console build and Playwright (the merge gate)"
	@echo "make check-fast  the lead's local check (project.yaml checks.fast): everything of make check up to the tests, then the unit tests of the files changed since its last green run here, or by the whole branch without one (CHECK_FAST_ALL=1: all of them), then, where the Console or the basalt-ui version changed, the tablet's 44 px test (it reports, never refuses; scripts/tablet-touch.sh); the quick checks (make check-quick) run before the test slot; CI runs the full gate sharded"
	@echo "make quick   format, lint, types and the tests this change can break, browser tests included (scripts/affected.ts); prints how many of how many it ran"
	@echo "make check-quick  the checks of a few seconds that need only the tree (generated files, docs, screen words, pins, dead code, charters, boundaries, per-row zod schemas, retired words, public scan): no test slot"
	@echo "make merge-guard  run right before merging a PR: refuses unless the branch contains origin/master, its migration numbers are free, the head's CI finished green and master's last finished CI run is not red (--allow-red only for the change that fixes a red master)"
	@echo "make docs-check  the README's shape (its six pictures, no fenced block, an opening of at most 80 words and at most 600 below it, local links) and the result numbers of the README and the guide's start page against docs/results.json, docs/settings.md against the settings loaders, the loops table of docs/architecture.md against the loop code, the guide's reference pages against their generators; also this repo's hygiene probe \`readme\`"
	@echo "make public-scan  no tracked file names a host, a secret, an account or a work repo (scripts/public-scan.ts); factory land runs it before a plan-only push"
	@echo "make hygiene-tools  install the host tools of the hygiene probes that Homebrew provides (osv-scanner, for the advisories probe)"
	@echo "make accounts-bundle  build packages/accounts into one file (packages/accounts/dist/claude-account, ACCOUNTS_OUT=<path>) that runs with bun alone: the claude-account for a machine without the factory"
	@echo "make marks-bar  build the toolbar script of packages/marks-bar (packages/marks-bar/dist/toolbar.js), the file the marks listener serves at /marks/toolbar.js"
	@echo "make guide-check  the guide (docs/guide): its own install, Basalt tokens current, pages and links into master (scripts/guide-links.ts), the VitePress build"
	@echo "make test    the unit tests and the scenarios"
	@echo "make e2e     build the Console and run its Playwright suite against a seeded server (tests/e2e; screenshots land in tests/e2e/out/screenshots here, a step host returns only tests/e2e/out/look)"
	@echo "make e2e-walks  the screen walks no pull request runs (tests/e2e/wide: the other widths and themes), one at a time (nightly on master)"
	@echo "make e2e-clock  the browser files that read the clock, run in the time zones where it is now 00, 06 and 23 o'clock (nightly on master, not per pull request)"
	@echo "make old-bundle  the Console of an older commit (BASE=<commit>, by default the newest at least 24 hours old) on today's server: fails when its open Overview reads more than 60 times in a minute, shows the error page or misses new Errands in its count (tests/e2e/old-bundle.ts)"
	@echo "make shot  the design round's basalt-ui shot of this tree on the live server's data at 390, 1024, 1280 and 1800 wide (apps/console/.shots/live; SHOT_ROUTES=\"/ /work\" walks those alone, a bare run the places, one chat and every named state); SHOT_SEEDED=1 shoots a seeded world into .shots/seeded; basalt-ui shot detect --out .shots/live in apps/console lists the findings"
	@echo "make demo    one Issue from filed to verified on fakes (no agw, terminal host or account; needs Bun, git and a local Postgres install): builds the Console, runs the real server on a private Postgres, prints each step and the Console address, stays up until interrupted (DEMO_ONCE=1 exits 0 once the Issue has closed done)"
	@echo "make fmt     apply formatting"
	@echo "make deploy  deploy origin/master (or FACTORY_REF=<branch>) on the mini: release, LaunchAgent, health check, rollback (DRY_RUN=1 prints the plan)"
	@echo "make rollback swap back to the previous release (data/previous-sha): service, /health at the old sha, current, CLI, door (DRY_RUN=1 prints the plan)"
	@echo "make drill   the weekly drill on the mini: five failure cases on the scratch project, GREEN or NOT GREEN each, a failed case files a signal (DRY_RUN=1 prints the cases and touches nothing)"
	@echo "make drill-setup install the drill's weekly schedule (jobrun under launchd) from the main checkout (DRY_RUN=1 prints the plist)"
	@echo "make host-drill HOST=<name> three failure cases with a scratch lead on that lead host (link cut 3 minutes, link cut past its silence, container killed), GREEN, NOT GREEN or SKIPPED each (CASES=container-killed runs that one alone, beside other leads; DRY_RUN=1 prints the cases and touches nothing)"
	@echo "make issue-rows-check replay every Issue of the live database against its row factory.issues (through the live release's launcher): exit 1 on a mismatch, an unfilled row or a log that does not replay"
	@echo "make version print the deployed commit sha (one line; what the hold checks the shipped commits against)"
	@echo "make verify  prove the deployment: /health at the deployed sha, which is origin/master (or FACTORY_REF; behind it only by docs/tests, or by a merge younger than FACTORY_VERIFY_DEPLOY_GRACE_S=1800 whose deploy is pending, is fine), and the factory CLI against it; factory mark doctor walks the marks path with a probe mark; every enabled Claude account's settings hold the hooks.json entries"

# Tests start a private Postgres cluster (initdb) in a temp dir: PG_BIN_DIR points at the binaries when they are not on PATH.
check:
	@$(MAKE) --no-print-directory check-static
	@$(MAKE) --no-print-directory check-steps

# The lead's check after each change (project.yaml `checks.fast`): its own slot name, so the ledger learns its peak apart from the whole gate's.
# Two parts: the home part below formats the worktree (bun fmt), then runs check-quick (seconds, and no
# slot) and check-static-steps (a `factory slot run`: a step host or a mini test slot, as placement picks: scripts/static-steps.sh); the slot's part (check-fast-steps: the changed files' unit tests) edits nothing and is project.yaml
# `steps.check-fast`, `remote: true`: when the mini's line is long it runs on the step host (docs/architecture.md "Steps off
# the mini"), over the tree as formatted here.
# The slot's command is a bare `make`, not $(MAKE): that is the mini's absolute path (an Xcode make), which the step host lacks (exit 127).
#
# A lead's tree is formatted first: a format-only red used to cost a whole slot wait (up to 12 min measured) plus a rerun,
# and 11 of 21 steps of a day exited non-zero (#1639). CI ($$CI set) keeps the read-only `bun fmt --check` of
# check-static-steps, so an unformatted head still fails there.
# The slot's make gets the caller's CHECK_FAST_ALL and UNIT_BAIL as its own command-line words (sw-host-check-vars). A step host
# passes on only PASSED_ENV and the step's `vars` (apps/cli/src/remote-step.ts), so a value set in the environment never reaches
# the unit tests there. Unset, nothing is added and the command stays as it was. UNIT_BAIL counts as set when the command line
# or the environment names it, an empty value included: the Makefile's own `?=` default has origin "file".
CHECK_FAST_STEP_WORDS = $(if $(CHECK_FAST_ALL),'CHECK_FAST_ALL=$(subst ','\'',$(CHECK_FAST_ALL))') $(if $(filter-out file default,$(origin UNIT_BAIL)),'UNIT_BAIL=$(subst ','\'',$(UNIT_BAIL))') $(if $(UNIT_SINCE),'UNIT_SINCE=$(subst ','\'',$(UNIT_SINCE))')

check-fast:
	@out=$$(bun install --frozen-lockfile 2>&1) || { echo "$$out"; exit 1; }
	@if [ -z "$$CI" ]; then before=$$(git diff | cksum); bun fmt --no-script . >/dev/null; \
	  [ "$$before" = "$$(git diff | cksum)" ] || echo "==> bun fmt reformatted files in this tree: commit them"; fi
	@$(MAKE) --no-print-directory check-quick || { echo "==> a quick check failed before any test slot was asked for"; exit 1; }
	@bash scripts/static-steps.sh $(MAKE)
	@bash scripts/unit-since.sh take
	@$(call slot,check-fast) make --no-print-directory check-fast-steps $(CHECK_FAST_STEP_WORDS)
	@bash scripts/unit-since.sh keep
	@bash scripts/tablet-touch.sh make

# The tests this change can break (scripts/affected.ts), with format, lint and types: unit tests and scenarios in one slot,
# then the browser tests, which take their own. It prints how many of how many it ran.
quick:
	@out=$$(bun install --frozen-lockfile 2>&1) || { echo "$$out"; exit 1; }
	@if [ -z "$$CI" ]; then before=$$(git diff | cksum); bun fmt --no-script . >/dev/null; \
	  [ "$$before" = "$$(git diff | cksum)" ] || echo "==> bun fmt reformatted files in this tree: commit them"; fi
	@$(MAKE) --no-print-directory check-quick
	@bash scripts/static-steps.sh $(MAKE)
	@$(call slot,quick) $(MAKE) --no-print-directory quick-steps FACTORY_SLOT_ACTIVE=1

# The tests of `make quick`, run inside the step `<project> quick` (the quick budget judges that step's run time).
quick-steps:
	@bun scripts/quick.ts tests
	@bun scripts/quick.ts e2e

# The suites of `make check`, one after the other, each as its own step (`unit`, `scenarios`, `e2e`, all `remote: true`): each asks
# for a test slot of its own, so placement may send it off the mini. No lease around them, or none could leave. A lead sees
# "queued for a test slot" and waits, it does not poll the load. check-static runs before them, outside any slot.
check-steps:
	@$(MAKE) --no-print-directory test
	@$(MAKE) --no-print-directory e2e
	@echo "==> check passed"

# check-quick and check-static-steps have run by now (check-fast, in CI too), so the slot does not run them again (Issue 5115).
check-fast-steps:
	@echo "==> install (bun install --frozen-lockfile)"
	@bun install --frozen-lockfile
	@$(MAKE) --no-print-directory test-unit-changed-run
	@echo "==> check-fast passed (CI runs the scenarios and the Console suite)"

# The checks of a few seconds at most that need only the tree: generated files, docs, screen words, and the pins, dead code,
# boundaries, retired words and public hygiene. The lead's check-fast runs them before it asks for a test slot, so one of them
# red costs no slot wait and no slot minutes (Issues 3958, 4964); check-static runs them first, for CI.
check-quick:
	@echo "==> console tokens and the managed basalt-ui files are current (basalt-ui sync --check)"
	@bun run --cwd apps/console tokens:check
	@echo "==> console stylesheets follow basalt-ui's rules (basalt-ui lint; the record is .basalt/record.txt)"
	@bun run --cwd apps/console lint
	@echo "==> console artifact templates are current (scripts/templates.ts)"
	@bun run --cwd apps/console templates:check
	@echo "==> console InfoHint definitions are current (scripts/language.ts)"
	@bun run --cwd apps/console language:check
	@echo "==> console copy follows the voice rules (apps/console/scripts/copy.ts)"
	@bun run --cwd apps/console copy
	@echo "==> shard weights name no missing test file (scripts/shard.ts --check)"
	@bun scripts/shard.ts --check
	@echo "==> retired words in README.md (every visitor reads it; CI's unit jobs check it too)"
	@bun scripts/retired-words.ts --files README.md
	@echo "==> README agrees with the code (make docs-check)"
	@$(MAKE) --no-print-directory docs-check
	@echo "==> state words on screens (scripts/vocabulary.ts)"
	@bun scripts/vocabulary.ts
	@echo "==> guide pages and links into master (scripts/guide-links.ts)"
	@bun scripts/guide-links.ts
	@echo "==> generated blocks of docs/language.md are current (apps/server/scripts/language-reference.ts --check)"
	@bun apps/server/scripts/language-reference.ts --check
	@echo "==> project.yaml schema and key reference are current (scripts/project-schema.ts --check)"
	@bun scripts/project-schema.ts --check
	@echo "==> docs/hygiene.md is current (scripts/hygiene-doc.ts --check)"
	@bun scripts/hygiene-doc.ts --check
	@echo "==> generated CLI is current (apps/cli/scripts/generate.ts --check)"
	@bun apps/cli/scripts/generate.ts --check
	@echo "==> KPI table of docs/product.md is the catalog (scripts/kpi-table.ts --check)"
	@bun scripts/kpi-table.ts --check
	@echo "==> the Herdr glance mod and the Hermes skill hold the reason table (scripts/reason-clients.ts --check)"
	@bun scripts/reason-clients.ts --check
	@echo "==> tool pins equal the basalt-config base (pins.ts)"
	@bun node_modules/basalt-config/src/pins.ts
	@echo "==> dead code the change introduces (fallow audit, against the merge base; .fallowrc.json)"
	@bunx --no-install fallow audit --only dead-code $(if $(UNIT_BASE),--base $(UNIT_BASE)) --quiet
	@echo "==> team charters hold their verbs to the policy rows (scripts/charters.ts)"
	@bun scripts/charters.ts
	@echo "==> boundaries (scripts/boundaries.ts)"
	@bun scripts/boundaries.ts
	@echo "==> no zod object schema built per row (scripts/row-schemas.ts)"
	@bun scripts/row-schemas.ts
	@echo "==> retired words (scripts/retired-words.ts)"
	@bun scripts/retired-words.ts
	@echo "==> no bare console.warn or console.error in the server (scripts/console-sites.ts)"
	@bun scripts/console-sites.ts
	@echo "==> public hygiene (scripts/public-scan.ts)"
	@$(MAKE) --no-print-directory public-scan

# Everything that is not a test run: CI's `static` job runs these through check-fast.
check-static:
	@echo "==> install (bun install --frozen-lockfile)"
	@bun install --frozen-lockfile
	@$(MAKE) --no-print-directory check-quick
	@$(MAKE) --no-print-directory check-static-steps

# check-static after its install and the quick checks: format, lint, doctor, shellcheck and the typechecks.
check-static-steps:
	@echo "==> the live plan files load (factory plan check docs/plan; a plan-folder change runs no unit test in CI)"
	@out=$$(bun apps/cli/bin/factory.ts plan check docs/plan 2>&1) || { echo "$$out"; exit 1; }
	@echo "==> format (bun fmt --check)"
	@bun fmt --no-script --check .
	@echo "==> lint (bun lint --type-aware, zero warnings)"
	@bun lint --no-script -c .oxlintrc.repo.json --type-aware --deny-warnings --ignore-pattern 'apps/server/**' apps packages tests scripts
	@bun lint --no-script -c apps/server/.oxlintrc.json --type-aware --deny-warnings apps/server
	@echo "==> basalt-server doctor (apps/server; its exceptions: apps/server/package.json basaltServer.doctor.allow)"
	@apps/server/node_modules/.bin/basalt-server doctor apps/server --entry src/main.ts
	@echo "==> shellcheck"
	@shellcheck $$(git ls-files "scripts/*.sh")
	@echo "==> typecheck (bun check)"
	@bun check --no-script
	@echo "==> typecheck accounts (packages/accounts: the ported picker keeps its own index access rule)"
	@bun check --no-script -p packages/accounts/tsconfig.json
	@echo "==> typecheck marks-bar (packages/marks-bar: a page's script, so the DOM library)"
	@bun check --no-script -p packages/marks-bar/tsconfig.json
	@echo "==> typecheck console (apps/console)"
	@bun run --cwd apps/console typecheck
	@echo "==> typecheck e2e (tests/e2e)"
	@bun check --no-script -p tests/e2e/tsconfig.json
	@echo "==> next free migration number (scripts/merge-guard.ts): $$(bun scripts/merge-guard.ts --next-migration)"

# The self-contained claude-account for a machine without the factory (packages/accounts/docs/accounts.md): one file, runs with bun alone. ACCOUNTS_OUT overrides the path.
accounts-bundle:
	@bun packages/accounts/scripts/build.ts $(ACCOUNTS_OUT)

# The guide (docs/guide) has its own package and lockfile, outside the workspace: only this target installs it (CI: the `static` job).
guide-check:
	@echo "==> guide install (bun install --frozen-lockfile in docs/guide)"
	@bun install --cwd docs/guide --frozen-lockfile
	@echo "==> guide tokens are current (basalt-ui tokens:check)"
	@bun run --cwd docs/guide tokens:check
	@echo "==> guide pages and links into master (scripts/guide-links.ts)"
	@bun scripts/guide-links.ts
	@echo "==> guide build (vitepress build)"
	@bun run --cwd docs/guide build

# The tests run in one of the host's test slots (FL7) when `factory` is installed, so parallel checks do not pile their
# load onto each other; without it (CI) the bare command. That is the installed CLI of the running core until the
# cutover. A server that is down is waited for like a restart, then the tests run under a host-local slot.
# Not the checkout directory: every lead works in its own worktree (factory-719-1 ...), and the ledger and the grant rule
# learn a step's peak by its exact name, so a name per directory would never carry a peak from one lead to the next.
SLOT_PROJECT = software-factory
slot = $(if $(shell command -v factory 2>/dev/null),factory slot run --name "$(SLOT_PROJECT) $(1)" --,)

# `factory slot run` sets FACTORY_JUNIT_DIR for the command it runs and posts the *.xml files left there beside the step's cost
# (test results per run: flaky tests, failed-run minutes). Unset (CI, a run without a slot): no JUnit file.
JUNIT = $(if $(FACTORY_JUNIT_DIR),--reporter=junit --reporter-outfile=$(FACTORY_JUNIT_DIR)/$(1).xml)

test: test-unit test-scenarios

# UNIT_SHARD=1/3 runs the files scripts/shard.ts plans for the first of three shards (CI's matrix; seconds per file in
# scripts/unit-shard-weights.json). Bun's own --shard cuts by file count, and one half held the slow factory land tests. Unset,
# all of them. UNIT_SHARD=none leaves the unit tests of `check-fast` out (CI's `static` job, whose unit tests are jobs of the matrix).
# Outside CI and a held slot the target takes the slot `unit` (project.yaml `steps.unit`, remote: the tests start their own
# Postgres) and runs this same target inside it, so the run there writes its JUnit file. The inner call carries the mark itself:
# a `slot run` that got no slot sets none, and the target would call back.
test-unit:
	@if [ -z "$$CI" ] && [ -z "$$FACTORY_SLOT_ACTIVE" ] && command -v factory >/dev/null 2>&1; then \
	  factory slot run --name "$(SLOT_PROJECT) unit" -- $(MAKE) --no-print-directory test-unit FACTORY_SLOT_ACTIVE=1 $(if $(UNIT_SHARD),UNIT_SHARD='$(UNIT_SHARD)') UNIT_BAIL='$(UNIT_BAIL)'; \
	else echo "==> unit tests (bun test apps packages scripts integrations$(if $(UNIT_SHARD), shard $(UNIT_SHARD)))"; \
	  $(if $(UNIT_SHARD),files=$${CI_FILES:-$$(bun scripts/shard.ts unit $(UNIT_SHARD))} || exit 1;) \
	  bun test $(LOCAL_BAIL) $(call JUNIT,unit) $(UNIT_PARALLEL) $(if $(UNIT_SHARD),$$files,./apps ./packages ./scripts ./integrations); fi

# The unit tests of what the branch changed (bun follows the imports from each changed file; committed and uncommitted
# changes against the merge base with origin/master). CHECK_FAST_ALL=1 (CI's `static` job) runs every unit test.
# The lead's run stops at the first failing test (UNIT_BAIL=--bail): a red run used to go on through every remaining file, and
# its minutes were a third of the slot time of failed software-factory runs (Issue 2375; the failing test itself takes seconds).
# `make check-fast UNIT_BAIL=` lists every failure in one run, as CI does.
UNIT_BAIL ?= --bail
# `make test`, `make check` and the `test`/`unit` steps run in a lead's slot too: outside CI (`CI` unset) they stop at the first failing test as the lead's check-fast does, CI lists every failure (Issue 8961).
LOCAL_BAIL = $(if $(CI),,$(UNIT_BAIL))
# The unit files run in 4 worker processes: each file has a database of its own (tests/support/pg.ts), so the files do not meet. The whole suite took
# 419 s serial and 124 s with 4 workers on the mini (4201 tests, all green; Issue 3190), and a slot's minutes are wall time. `UNIT_PARALLEL=` runs them serially.
UNIT_PARALLEL ?= --parallel=4
UNIT_BASE = $(shell git merge-base HEAD origin/master 2>/dev/null)
# The tree the last green check-fast of this worktree tested (scripts/unit-since.sh): the unit tests then cover only what changed
# since. Empty (no green run, a rebase, CI, CHECK_FAST_ALL) means the whole branch; `make check-fast UNIT_SINCE=` turns it off.
# Neither `take` nor `keep` shares a recipe line with $(MAKE): `make -n` would run it and store a green that never ran.
UNIT_SINCE ?= $(if $(CI)$(CHECK_FAST_ALL),,$(shell bash scripts/unit-since.sh read))
# A lead's own `make test-unit-changed` takes the slot `unit-changed`, a step of its own (project.yaml `steps.unit-changed`,
# `remote: true`), so placement may take a step host as check-fast's does. The step's command is a bare `make` that names the
# variables it reads on its command line (CHECK_FAST_STEP_WORDS): a value set on the command line is not in the environment a
# step host receives, so `vars` alone would drop it.
test-unit-changed:
	@$(call slot,unit-changed) make --no-print-directory test-unit-changed-run $(CHECK_FAST_STEP_WORDS)

# The run itself takes no slot: check-fast-steps and a step host already hold one, and a nested `slot run` under this step's
# name would print a declared-remote notice on every check-fast run.
test-unit-changed-run:
	@if [ "$(UNIT_SHARD)" = none ]; then echo "==> no unit tests here (UNIT_SHARD=none)"; elif [ -n "$(CHECK_FAST_ALL)" ] || [ -z "$(UNIT_BASE)" ]; then $(MAKE) --no-print-directory test-unit; else \
	  echo "==> unit tests of the changed files (bun test --changed), the branch's own test files first (scripts/unit-changed.sh)"; \
	  UNIT_SINCE='$(UNIT_SINCE)' bash scripts/unit-changed.sh $(UNIT_BASE) $(UNIT_PARALLEL) $(UNIT_BAIL); fi

# SHARD=1/3 runs the files scripts/shard.ts plans for the first of three shards of the scenarios (CI's matrix; seconds per file in
# tests/scenarios/shard-weights.json); unset, all of them. The files run in UNIT_PARALLEL's worker processes, as the unit tests do:
# each scenario file has a world of its own (a /tmp directory, its fake hc and agw, a Postgres database of its own), and a file that
# shares a port, a process or a database with another is listed in tests/scenarios/serial.txt and runs after them, one at a time
# (scripts/test-scenarios.sh). `UNIT_PARALLEL=` runs them all serially. Outside CI and a held slot the target takes the slot
# `scenarios` (project.yaml `steps.scenarios`, remote) and runs this same target inside it; a step host has no `factory`, so it runs the script.
test-scenarios:
	@if [ -z "$$CI" ] && [ -z "$$FACTORY_SLOT_ACTIVE" ] && command -v factory >/dev/null 2>&1; then \
	  factory slot run --name "$(SLOT_PROJECT) scenarios" -- $(MAKE) --no-print-directory test-scenarios FACTORY_SLOT_ACTIVE=1 $(if $(SHARD),SHARD='$(SHARD)') UNIT_BAIL='$(UNIT_BAIL)'; \
	else echo "==> scenarios (bun test tests$(if $(SHARD), shard $(SHARD)))"; \
	  env FILES="$$CI_FILES" PARALLEL='$(UNIT_PARALLEL)' BAIL='$(LOCAL_BAIL)' FACTORY_JUNIT_DIR="$$FACTORY_JUNIT_DIR" bash scripts/test-scenarios.sh $(SHARD); fi

# The toolbar script the marks listener serves at /marks/toolbar.js (packages/marks-bar/dist, never committed); a release builds it (scripts/deploy.sh build_marks_bar).
marks-bar:
	@bun run --cwd packages/marks-bar build

# The Console is built first (the global setup serves apps/console/dist); `bun test` never collects tests/e2e (*.e2e.ts). Playwright runs under Bun.
# E2E_SHARD=2/4 runs the files scripts/shard.ts plans for that shard (seconds per file in tests/e2e/shard-weights.json). A lead names the
# files of what it touched, E2E_FILES="work phone-fit": CI runs them all. Neither set, all of them. The names are anchored at
# tests/e2e/, as Playwright matches a filter against the absolute path and a bare "work" matches every file under .claude/worktrees.
# Outside CI the run has three workers, each with a world of its own (tests/e2e/global-setup.ts): E2E_FILES passes --workers as the files named when fewer than that.
# A step host's image says how many it has cores for (E2E_WORKERS, tests/e2e/step.Dockerfile).
E2E_MOST = $(or $(E2E_WORKERS),3)
# E2E_TEST="<words of one test's title>" runs that test of the named files alone (tests/e2e/playwright.config.ts); a red run prints the line.
E2E_TEST_WORD = $(if $(E2E_TEST),E2E_TEST='$(subst ','\'',$(E2E_TEST))')
# A lead's `make e2e E2E_FILES=…` takes the slot `e2e-files` (the step `e2e-files` in project.yaml: placement takes an arm64 step host when one is sooner, else the
# mini in its own slot); a bare `make e2e`, or one with a shard, the slot `e2e` (the step `e2e`). Not in CI, not inside a slot already: those run here.
# Only tests/e2e/out/look/ comes back from a step host (project.yaml `returns`); a named file that writes to /tmp gets one line.
e2e:
	@if [ -n "$$E2E_TEST" ] && [ -z "$(E2E_FILES)" ]; then echo 'E2E_TEST (one test'\''s title) needs E2E_FILES (the file that holds it)' >&2; exit 2; fi
	@$(if $(E2E_FILES),sh scripts/e2e-tmp-line.sh $(foreach f,$(E2E_FILES),tests/e2e/$(if $(findstring wide/,$(f)),wide/)$(notdir $(f))*))
	@if [ -z "$$CI" ] && [ -z "$$FACTORY_SLOT_ACTIVE" ] && command -v factory >/dev/null 2>&1; then \
	  if [ -n "$(E2E_FILES)" ] && [ -z "$(E2E_SHARD)" ]; then factory slot run --name "$(SLOT_PROJECT) e2e-files" -- $(MAKE) --no-print-directory e2e-files E2E_FILES='$(E2E_FILES)' $(E2E_TEST_WORD) $(if $(E2E_WORKERS),E2E_WORKERS='$(E2E_WORKERS)'); \
	  else factory slot run --name "$(SLOT_PROJECT) e2e" -- $(MAKE) --no-print-directory e2e FACTORY_SLOT_ACTIVE=1 E2E_SHARD='$(E2E_SHARD)' E2E_FILES='$(E2E_FILES)' $(E2E_TEST_WORD) $(if $(E2E_WORKERS),E2E_WORKERS='$(E2E_WORKERS)'); fi; \
	else $(MAKE) --no-print-directory e2e-files E2E_SHARD='$(E2E_SHARD)' E2E_FILES='$(E2E_FILES)' $(E2E_TEST_WORD) $(if $(E2E_WORKERS),E2E_WORKERS='$(E2E_WORKERS)'); fi

# Takes no slot: its caller holds one (`make e2e`, the step `e2e-files` or `e2e` on a step host, or CI's job).
e2e-files:
	@echo "==> console build (apps/console/dist)"
	@bun run --cwd apps/console build
	@$(MAKE) --no-print-directory marks-bar
	@echo "==> e2e (playwright, tests/e2e$(if $(E2E_SHARD), shard $(E2E_SHARD)))"
	@$(if $(E2E_SHARD),files=$${CI_FILES:-$$(bun scripts/shard.ts e2e $(E2E_SHARD))} || exit 1;) \
	  $(if $(findstring wide/,$(E2E_FILES)),E2E_WIDE=1) bunx --bun playwright test -c tests/e2e/playwright.config.ts $(if $(E2E_FILES),--workers=$(if $(word $(E2E_MOST),$(E2E_FILES)),$(E2E_MOST),$(words $(E2E_FILES)))) $(if $(E2E_SHARD),$$files,$(foreach f,$(E2E_FILES),tests/e2e/$(if $(findstring wide/,$(f)),wide/)$(notdir $(f))))

# The screen walks that no pull request runs (tests/e2e/wide: the other widths and themes), one at a time: nightly on master
# (.github/workflows/nightly-wide.yml). One of them: make e2e E2E_FILES="wide/screenshots-tablet-dark".
e2e-walks:
	@$(MAKE) --no-print-directory e2e E2E_WORKERS=1 E2E_FILES='$(patsubst tests/e2e/%,%,$(wildcard tests/e2e/wide/*.e2e.ts))'

# The browser files that read the clock, at three hours of the day: a time zone in which it is now 00, 06 and 23 o'clock, so a
# test that holds only for some hours of the day fails here. The instants stay real, so the server, its seeded rows and the
# pages agree (a page clock fixed ahead of or behind them reads fresh figures as old). Not per pull request (three runs of
# CI minutes): once a night on master (.github/workflows/e2e-clock.yml). An Etc/GMT zone's sign is inverted: Etc/GMT-2 is UTC+2.
E2E_CLOCK_FILES ?= overview.e2e.ts subscriptions.e2e.ts agent.e2e.ts old.e2e.ts
E2E_CLOCK_HOURS ?= 0 6 23
e2e-clock:
	@for h in $(E2E_CLOCK_HOURS); do \
	  zone=$$(H=$$h bun -e 'const o = ((Number(process.env.H) - new Date().getUTCHours() + 36) % 24) - 12; console.log(o === 0 ? "UTC" : "Etc/GMT" + (o > 0 ? "-" : "+") + Math.abs(o))') || exit 1; \
	  echo "==> e2e at $$h o'clock (TZ=$$zone)"; \
	  TZ="$$zone" $(MAKE) --no-print-directory e2e E2E_FILES='$(E2E_CLOCK_FILES)' || exit 1; \
	done

# A page stays open while the server moves on: the Console of an older commit on today's server (tests/e2e/old-bundle.ts).
# The old commit is built in a temporary folder with its own locked dependencies; the folder goes with the recipe.
old-bundle:
	@base=$$(if [ -n '$(BASE)' ]; then git rev-parse --verify --quiet '$(BASE)^{commit}'; else git rev-list -1 --before='24 hours ago' HEAD; fi); \
	  [ -n "$$base" ] || { echo "old-bundle: no commit for BASE=$(BASE) (a shallow clone holds none a day old)" >&2; exit 1; }; \
	  old=$$(mktemp -d) && trap 'rm -rf "$$old"' EXIT INT TERM && \
	  echo "==> the Console of $$(git log -1 --format='%h, %ci, %s' $$base)" && \
	  git archive $$base | tar -x -C "$$old" && \
	  (cd "$$old" && bun install --frozen-lockfile && bun run --cwd apps/console build) && \
	  bun run --cwd apps/console build && $(MAKE) --no-print-directory marks-bar && \
	  $(call slot,old-bundle) bun tests/e2e/old-bundle.ts "$$old/apps/console/dist"

# The design round's shots on the live server's data (tests/e2e/shot-live.ts): `make shot`, or `make shot SHOT_ROUTES="/ /work"`.
# SHOT_SEEDED=1 shoots one seeded world instead (tests/e2e/shot.ts), which needs no server.
shot:
	@bun run --cwd apps/console build
	@$(MAKE) --no-print-directory marks-bar
	@$(call slot,shot) bun tests/e2e/$(if $(SHOT_SEEDED),shot,shot-live).ts $(SHOT_ROUTES)

# The demo (scripts/demo.ts) is the scenario suite's world, not the host: a private Postgres, the fake hc and agw, a scratch repo. It reads no setting of the host.
demo:
	@bun run --cwd apps/console build
	@bun scripts/demo.ts

fmt:
	@bun fmt --no-script .

# A release (~/.software-factory/releases/<sha>, live via `current`) is what runs, never this checkout; scripts/deploy.sh owns the steps.
deploy:
	@DRY_RUN="$(DRY_RUN)" /bin/bash scripts/deploy.sh

rollback:
	@DRY_RUN="$(DRY_RUN)" /bin/bash scripts/deploy.sh rollback

# The failure drill (docs/operations.md "The weekly drill"): runs against the live factory, so only from the mini's main checkout.
drill:
	@DRY_RUN="$(DRY_RUN)" /bin/bash scripts/gameday/drill.sh

drill-setup:
	@DRY_RUN="$(DRY_RUN)" /bin/bash scripts/gameday/drill-setup.sh

# Cuts the server's link to one lead host and kills a scratch lead's container (docs/operations.md "The host drill").
host-drill:
	@DRY_RUN="$(DRY_RUN)" HOST="$(HOST)" /bin/bash scripts/gameday/host-drill.sh

verify:
	@/bin/bash scripts/verify.sh

# Reads only; the server's boot writes a row that is empty or differs from its replay (apps/server/src/adapters/postgres/issue-rows.ts).
issue-rows-check:
	@FACTORY_LAUNCH_ENTRY=apps/server/src/issue-rows-check.ts /bin/bash "$${FACTORY_ROOT:-$$HOME/.software-factory}/current/scripts/launch.sh"

version:
	@/bin/bash scripts/version.sh

# A lead runs this right before it merges its pull request (AGENTS.md "Merging"): rebased, free migration number, green master.
merge-guard:
	@bun scripts/merge-guard.ts $(MERGE_GUARD_ARGS)

# `factory land` asks this after each rebase: the renames (`<from> <to>` lines) that free the branch's migration numbers; it renames them in the branch's commits and keeps the review
merge-renumber:
	@bun scripts/merge-guard.ts --renumber

# `factory land` runs this after each rebase and commits what it changed among the `merge=generated` files of .gitattributes
merge-regenerate:
	@bun install --frozen-lockfile >/dev/null
	@bun apps/cli/scripts/generate.ts >/dev/null
	@bun apps/server/scripts/language-reference.ts >/dev/null
	@bun run --cwd apps/console language >/dev/null
	@bun scripts/kpi-table.ts >/dev/null
	@bun scripts/project-schema.ts >/dev/null
	@bun scripts/hygiene-doc.ts >/dev/null
	@bun scripts/loops-table.ts --write >/dev/null
	@bun scripts/settings-table.ts --write >/dev/null
	@bun scripts/guide-reference.ts >/dev/null

# `factory land` asks this inside the merge window after a rebase: exit 0 merges without waiting for CI on the rebased head (NL66)
merge-disjoint:
	@bun scripts/merge-guard.ts --disjoint

# Host tools of the hygiene probes: osv-scanner is for the hygiene `advisories` probe (Cargo, Python and Swift lockfiles); idempotent.
hygiene-tools:
	@brew list osv-scanner >/dev/null 2>&1 || brew install osv-scanner
	@osv-scanner --version

# Also run by factory land before the push of a plan-only range, which no CI reads first.
public-scan:
	@bun scripts/public-scan.ts

# The README is six pictures with a paragraph each: this fails on a picture left out or without both files, a fenced block, an opening over 80 words, more than 600
# words from the first heading on, or a local link that does not resolve; the result numbers of the README and the guide's start page must be docs/results.json
# (scripts/readme-results.ts --refresh reads the factory again). docs/settings.md is generated from the settings loaders (scripts/settings-table.ts) and fails
# when it is not what they say; so is the loops table of docs/architecture.md (scripts/loops-table.ts). The pictures of docs/pictures: each source has a current light and
# dark file, no tracked Markdown holds a Mermaid fence, and a marked label of a picture is one the contract has (scripts/pictures.ts). The guide's reference pages and the start page's six sections are current (scripts/guide-reference.ts). A step of check-static and this repo's hygiene probe `readme` (project.yaml `hygiene.probes`).
docs-check:
	@bun scripts/readme-check.ts
	@bun scripts/settings-table.ts --check
	@bun scripts/loops-table.ts --check
	@bun scripts/pictures.ts --check
	@bun scripts/guide-reference.ts --check
