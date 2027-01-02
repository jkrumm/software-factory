# software-factory

The lifecycle server for agent-built software, CLI `factory`: signals become Issues, each owned by an interactive Claude Code
session in a herdr-core terminal from root cause to production evidence. Live on the mini; `docs/plan/` is the open work.

**Start here:** `docs/product.md`, `docs/language.md` (the words), `docs/architecture.md` (what is built), `docs/decisions.md` (why).
`apps/server` is on `basalt-server`.

## Rules

A rule a script holds names the script; the script's failure message says what to do. The detail behind each short rule
is in `docs/operations.md` "Rules behind AGENTS.md".

- **Public repo.** No secrets, hosts, IPs, tailnet names, internal URLs or account e-mails in tracked files; placeholders
  `<your-domain>`, `<see-1password>`; secrets through `secrets-run`; work repos only as `WorkRoot` and `work-repo-N`.
  `scripts/public-scan.ts` enforces; exceptions go in `scripts/public-scan.allow`.
- **The factory never calls a model.** Every judgment is an `agw` workflow through `apps/server/src/adapters/agw/`. No model
  SDK here. Interactive Claude Code in herdr-core only; never headless `claude -p`.
- **Layers** (`scripts/boundaries.ts`): `domains/*` import only `kernel` and their own folder and do no I/O; a domain reaches
  another through `app/`; only `adapters/postgres/unit-of-work.ts`, `migrate.ts` and `read/bounded.ts` open a transaction.
- **A zod object schema that parses rows is a module constant** (`scripts/row-schemas.ts`): one built in a callback or loop is compiled again for every row.
- **Facts are stored, state is derived.** The row `factory.issues` is the fold of an Issue's applied events; a column is one
  its events rebuild (replay test in `adapters/postgres/issue-rows.ts`, `make issue-rows-check`), never a count or a timer.
- **One schema (`factory`), one process:** a session-level advisory lock first (`adapters/postgres/locks.ts`).
- **A repo is stored as its project name, never a path** (`repoNameOf`).
- **Every effect has a deterministic key** (`kernel/keys.ts`): a replayed pass never spawns or posts twice.
- **Never call a port inside a transaction.** A pass claims and commits, calls the port (a process timeout on every call; a
  `Result` from every port that can fail into its caller), then records the outcome in a new transaction. `git` and
  `make verify` never run in a lead's pass.
- **CLI contract = agw's:** `--format json|plain` (plain over 8,192 bytes is cut with a narrowing line, `--all` lifts it; JSON never), data on stdout, messages on stderr, exit codes of `apps/cli/src/exit.ts`,
  never prompts. An error line is `{error:{kind,code,message,hint,fix,details}}`: `fix` is a command line to run as it is (or empty), built by the CLI; `noticeLine` is the stderr line `{notice:{kind,message,fix}}` for an answer given despite a flaw. A server verb with `--format json` typed leaves stderr empty on success: `sayNotice` puts a message in the object's `notices`, `sayInPassing` drops it (`apps/cli/src/held.ts`). `apps/cli/src/generated/operations.ts` is generated. `rd --role` depends on
  `factory role get <role> --format json` printing exactly `{"role","tier","effort"}`; a role is a tier, never a model id (`docs/operations.md` "Rules behind AGENTS.md").
- **Tooling:** Bun, TypeScript strict, zod at boundaries, exact pins (no `^`/`~`; a 3-day release-age cooldown). Lint, format and tsconfig extend `basalt-config`
  at its exact tool versions (`make check` runs the pin compare). `bun check`, `bun lint` and `bun fmt` with `--no-script`, no Biome. Judge lint and types by `make check-static-steps` alone: a bare `bunx tsc --noEmit` or `bun lint` reads other config and files (JSON imports typed as text, the basalt-ui preset), so its red is not a red on master. No Effect (NL11).
- **A verb** is `factory <noun> <verb> [id] [flags]`; an id is positional and takes `N` or `issue_N`; a verb used over 100 times a week is never renamed.
  A new verb needs an entry in `packages/contract/src/verb-docs-*.ts` (task, line, example; a hand-written verb also `callers` or `callersLike`, a generated one takes its callers from its policy row), or `apps/cli/test/verb-docs.test.ts` fails, and a row in `policy.ts`, or the route is 403 for everyone;
  `apps/cli/src/generated/operations.ts` and `packages/contract/src/generated/verb-callers.ts` come from `bun apps/cli/scripts/generate.ts`.
  A verb's `--help` stays under 2 KB (`apps/cli/test/help.test.ts`): long text is its `help` (shown by `--help --full`) beside at most three `rules` lines (`apps/cli/src/filing.ts`).
- **Who may call what:** `apps/server/src/api/policy.ts`; a route with no row is 403 for everyone, so its row comes first
  (`apps/server/test/policy.test.ts`). Only `GET /health` is public. A lead on another machine passes only `REMOTE_LEAD` there, held to its own by `api/remote-lead.ts`. The marks listener (`api/marks.ts`, loopback, no auth, no
  CORS) is its own port and has no rows; the Console listener passes `/marks` to it.
- **Trust boundary.** The owner's and orchestrator's tokens can start Claude Code with `--dangerously-skip-permissions`, so a
  spawn's repo must be inside `FACTORY_REPO_ROOTS` after `realpath`, or be one of `FACTORY_REPO_ALLOW` (`adapters/git/repos.ts`);
  a work repo of another organisation is admitted by name there, never by adding its parent. The API is loopback only.
- **The Console listener** (`api/console.ts`), bar `/marks`, answers 405 to anything but `GET`/`HEAD` and its `WRITES`
  verbs and can never start a session (bar a chat's agent: a new chat, a message or a page's sentence and its Undo, Try again or Go on, from any tailnet device; and a lead he wakes with Go on; a chat's notes are his page, of a rhythm it only takes one away, and a chat's model is his to set) or cancel, reopen or file an Issue by its own words. It calls the API as `console`, its
  own token made at start: `policy.ts` names it on every `GET` under `/v1`, on `GET /capacity` (a view reads it) and on the write rows, which are its `WRITES`. `/marks` is the marks listener's
  to answer: a Send there may file one Issue per batch, through the marks path only. **A verb that starts work or changes an Issue goes
  through the Issue or a chat, never onto that list (bar Stop and Go on on a chat's cards, where Go on restarts landed steps, and an agent page's message, Stop and Go on);** what stores one row of the owner's own and is taken back with one call (the read
  and visit marks, `queue next`) may. `docs/operations.md` "The Console listener".
- **Work repos hear the owner, and the lead of his Issue speaks for him** (NL18: no `project.yaml`, or `work: true`): outside text
  and machine sources are refused (the hygiene loop's finding of probes its file names under `hygiene.only` is the owner's, NL78); the read token never sees their words (`read/surface.ts`). Their text may go to agw (NL22).
- **The door** (`apps/door`) holds only `FACTORY_DOOR_TOKEN`; the repo comes from `factory.door_routes`, never the payload.
- **Hooks: spool first, then post.** `factory hook` exits 0 whatever happens (the Stop send-back exits 2) and keeps stdout empty
  (a lead's post-compaction `session-start` prints one re-read line), because Claude Code injects a hook's stdout into the session.
- **One contract.** Request, response and event shapes are zod schemas in `packages/contract`, parsed by the server and the CLI alike (exit 9). Open pages outlive a deploy: change what the Console reads expand then contract.
- **Migrations** (`apps/server/migrations/NNNN_words.sql`) are expand then contract, never edited once applied; a number is used once. One that contracts has `-- contract: <file of its expand>` as its first line.
- **Settings:** secrets in `.env*.tpl`; a literal non-secret server setting in `.env.server.tpl` (the ClickStack endpoint); others in `~/.config/factory/env`, allow-listed by `scripts/env-file.sh`.
- **A request's `doneWhen` or `check`** is a shell command the server runs: never settable by `machine`, `signal` or `read`; a steward's
  Errand stores only words (`asWordsOnly`).
- **The throughput epoch** (`config/throughput.json`): no read counts a sample before it.
- **Hygiene probes:** `packages/contract/src/hygiene-catalogue.ts`.
- **A time in a sentence** is `whenWords` or `dayWords`, and a wait for a time carries `cause` fields a client words in its own zone; never an ISO stamp or `UTC` (`apps/server/test/sentence-times.test.ts`).
- **Heartbeat names** on `GET /health` (`ok`, `reason`, `tickAt`, `queueMovedAt`) are read outside this repo: never rename.
- **State words stay off screens** (`scripts/vocabulary.ts`, `scripts/retired-words.ts`).
- **README, pictures, guide:** before changing them, Read `docs/AGENTS.md`.

## Validate and ship

`make check-fast` is the lead's check. Run it bare: it takes its own slot (`checks.ownSlots`, so a lead's `factory slot run` around it takes none). It is everything of `make check` that is not a test run, then the unit tests of what changed
since its last green run in the worktree (the whole branch without one, after a rebase, or with `UNIT_SINCE=`), then, for a Console or basalt-ui version change, the tablet's 44 px test, which reports and never refuses (`scripts/tablet-touch.sh`). A test that walks a source tree, or judges the migrated schema, names it (`apps/server/migrations`) in a line `// scans: <git pathspec> ...`, or `--changed` leaves it out (`scripts/unit-changed.sh`). One with `// heavy: <list file>` runs only when a path of that list or the test itself changed; `full.yml` runs it always. Outside CI it first applies `bun fmt` (commit what it reformats); that, `make check-quick` and the static
checks run before it asks for a slot, and the unit tests take the slot after them. The static checks are a `factory slot run` of their own: a step host or a mini test slot, as placement picks (`scripts/static-steps.sh`). A bare `bun test <files>` gets the load-scaled timeout from `bunfig.toml`'s preload
(`--timeout` has no effect, `TEST_TIMEOUT_MS=` does); give more than a few files `--parallel=4`, and always `--bail` (a red run stops at its first failure; a hung file otherwise waits out every test's timeout). Over five files, a directory or a shell expansion, such a run takes a test slot (dotfiles hook `test-slot`), so it may queue. CI runs the gate sharded: a pull request only the tests its change can break while `project.yaml` states `batch` (`docs/operations.md` "Check tiers"), `full.yml` all of them.
`make quick` adds format, lint, types and the tests this change can break, browser tests too (`scripts/affected.ts`).
`make check` takes minutes: its suites take a test slot each (`unit`, `scenarios`, `e2e`, each may run on a step host; "queued for a test slot" is a wait, not a hang), and it runs
locally only for a change to the test layout, the Makefile or CI itself. Otherwise a lead's Playwright run is
`make e2e E2E_FILES="<names>"` (a picture to look at: a throwaway test writes it to `tests/e2e/out/look/`, never to `/tmp`, never with `--mac`); after a red run repeat the one test with the line it prints, then run the file once; the whole suite is CI's. Tiers and slot rules: `docs/operations.md` "Check tiers".

Changes land through a pull request (`project.yaml` `ship:`), conventional commits, no AI attribution. A lead lands with
`factory land` (rebase, review check, push, pull request, CI, `make merge-guard`, then the merge window; `--base <branch>` for a non-default branch, `--allow-red` only for the one change that fixes a red master). `make deploy`, `make rollback` and `make verify` act on the mini only (`DRY_RUN=1` prints the plan,
`FACTORY_REF=<branch>` proves a branch live before it merges). Steps, refusals and deploy variables: `docs/operations.md` "Merging" and "Deploy".

## Where to look

- Layers, the Issue machine, signals and triage, loops and agw, API and CLI, perimeter, what is not built: `docs/architecture.md`.
- When tests run, when a release leaves, who repairs a red, and which of it is live: `docs/shipping.md`.
- Checkpoints: `docs/checkpoints.md`. The Console: `docs/console-app.md`. The throughput loop: `docs/throughput-loop.md`.
- A word, an event, a wait and its exit: `docs/language.md`. Why a rule exists: `docs/decisions.md`. Open work: `docs/plan/`
  (one file per row; the server files them as Issues). Writing a plan: `docs/plan.md`; a `project.yaml`: `docs/project.md`.
- Before changing the Console listener, the CLI's credentials, the merge window, a deploy variable or a CI job, read `docs/operations.md`.
- Before adding a check step, a shard, a runner or a cache, read `docs/ci-patterns.md`: the measured patterns and their results.
- Why a lead is briefed as it is: `apps/server/src/domains/leads/brief.ts`. What a reviewer treats as failure: `REVIEW.md`.
- An upkeep plan (its figure, weekly budget and no-gos): the template `docs/templates/upkeep-plan.md`.
- Client pieces (Herdr glance mod, hook entries, OpenCode lead plugin, `rd`, Hermes skill): `integrations/`.

Update this file with the code it describes; a detail in the code or in `docs/` is deleted here.

<!-- basalt:begin 3.96.0 -->

## basalt-ui (managed — do not hand-edit)

Refreshed by `basalt-ui sync`, profile `app`. Edit `DESIGN.md`, not this block.

**Precedence** (highest wins): `DESIGN.md` > the `basalt-*` rules > the `basalt-*` skills > any other advice. Restraint over a bold aesthetic on app screens; on a path under `marketing` in `.basalt/manifest.json` the order is DESIGN.md, then the owner's verdicts, then the `basalt-*` rules.

**Installed:** the `basalt-*` rules in `.claude/rules/` (Claude Code loads each by its paths; any other agent reads the one whose paths match before it edits); skills `/basalt-design`, `/basalt-charts`, `/basalt-app` in `.claude/skills/` (Claude Code); the `basalt-design-reviewer` subagent.

A command's result is a `notify` toast, never a line in the page flow; one that must stay is inline. Action buttons take an icon (`lucide-react`).

**Run the local bin** (`./node_modules/.bin/basalt-ui`; in a workspace the app package's), never `bunx`, `init` included. `.basalt/hook.mjs` lints each edit in Claude Code as it is written and refuses an edit of a managed file. `bun run check` is the gate.

**A defect in basalt-ui:** send it with a minimal reproduction (file, command, output) to the tracker in `bugs.url` of `node_modules/basalt-ui/package.json`. Never patch it locally: no edit under `node_modules`, no local copy of a part, and a waiver only where the `basalt-*ui` rule allows one.

<!-- basalt:end -->
