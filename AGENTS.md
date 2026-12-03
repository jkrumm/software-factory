# software-factory

The lifecycle server for agent-built software, CLI `factory`: signals become Issues, each Issue is owned by an
interactive Claude Code session in a herdr-core terminal from root cause to production evidence. Live on the mini;
`docs/plan.yaml` is the open work.

**Start here:** `docs/product.md` → `docs/language.md` (the words) → `docs/architecture.md` (what is built) → `docs/decisions.md` (why).

## Rules

A rule a script holds names the script; the script's failure message says what to do. The detail behind each short rule
is in `docs/operations.md` "Rules behind AGENTS.md".

- **Public repo.** No secrets, hosts, IPs, tailnet names, internal URLs or account e-mails in tracked files. Placeholders:
  `<your-domain>`, `<see-1password>`. Secrets resolve at runtime through `secrets-run`. Work repos appear only as `WorkRoot`
  and `work-repo-N`. `scripts/public-scan.ts` (in `make check`) enforces; exceptions go in `scripts/public-scan.allow`.
- **The factory never calls a model.** Every judgment is an `agw` workflow through `apps/server/src/adapters/agw/`. No model
  SDK here. Interactive Claude Code in herdr-core only; never headless `claude -p`.
- **Layers:** `scripts/boundaries.ts` enforces them. `domains/*` import only `kernel` and their own folder and do no I/O;
  a domain reaches another through `app/`; only `adapters/postgres/unit-of-work.ts`, `migrate.ts` and `read/bounded.ts`
  open a transaction.
- **Facts are stored, state is derived.** The row `factory.issues` is the fold of an Issue's applied events, written from
  the Issue the machine returned in the event's transaction; its `version` guards the write. A column of the row is one its
  events rebuild, proven by the replay test (`adapters/postgres/issue-rows.ts`; `make issue-rows-check` on the live
  database); a count or timer of anything else is never a column. `domains/work/table.ts` is
  total; `make check` fails when a generated block of `docs/language.md` (states, waits, events, queue reasons, outcomes) is stale.
- **Dependencies point one way:** factory → agw, herdr-core, GitHub; nothing here is imported by agent-workflows.
- **One schema (`factory`), one process:** a session-level advisory lock first; keys live in `adapters/postgres/locks.ts`.
- **A repo is stored as its project name, never a path** (`repoNameOf`, `projectOf`).
- **Every effect has a deterministic key** (`kernel/keys.ts`), so a replayed pass never spawns, prompts or posts twice.
- **Never call a port inside a transaction.** A pass claims and commits, calls the port (every call has a process timeout;
  every port returns a `Result`, unless it cannot fail into its caller: a failure is already its value, or swallowed),
  then records the outcome in a new transaction. `git` and `make verify` never run in a lead's pass.
- **Deploy locks fail closed:** an unreadable or uncreatable lock refuses the deploy (exit 75 / 1).
- **CLI contract = agw's:** `--format json|plain`, data on stdout, messages on stderr, exit codes of `apps/cli/src/exit.ts`,
  never prompts. `apps/cli/src/generated/operations.ts` is generated; never edit it by hand. `rd --role` depends on
  `factory role get <role> --format json` printing exactly `{"role","tier","effort"}`; a role is a tier (`open|haiku|sonnet|opus`,
  never a model id) and an effort, and may name its `program` (a lead profile id, `claude-code` or `opencode`; `role get` never prints it), in
  `config/roles.json`, changed only on measured data. Only the row `open` names the open model's tier word; the launcher (`FACTORY_OPENCODE_BIN`) maps it, no id lives here.
- **Tooling:** Bun, TypeScript strict, zod at boundaries, exact pins (no `^`/`~`; a 3-day release-age cooldown; only the owner's own `basalt-config` and `basalt-ui` are excluded in `bunfig.toml`).
  Lint, format and tsconfig extend `basalt-config` (`.oxlintrc.json`, `oxfmt.config.ts` with `printWidth` 120, `sortPackageJson` off and the repo's ignore list as its only keys beyond the base, `tsconfig.json`);
  oxlint, oxfmt, oxlint-tsgolint and typescript sit at the base's exact versions (`make check` runs its pin compare). oxlint and oxfmt, no Biome. No Effect (NL11).
- **Who may call what:** `apps/server/src/api/policy.ts`. A route with no row is 403 for everyone, so its row comes first
  (`apps/server/test/policy.test.ts`). Only `GET /health` is public; when in doubt, the owner alone.
- **Trust boundary.** The owner's and orchestrator's tokens can start Claude Code with `--dangerously-skip-permissions`, so a
  spawn's repo must be inside `FACTORY_REPO_ROOTS` after `realpath`, or be one of `FACTORY_REPO_ALLOW` (`adapters/git/repos.ts`).
  A work repo of another organisation is admitted by name through the allowlist, never by adding its parent as a root.
  The API is loopback only; `FACTORY_REF=<branch>` deploys that branch, the same boundary.
- **The Console listener** (`api/console.ts`) answers 405 to anything but `GET`/`HEAD` bar its `WRITES` verbs, and can never
  start a session or cancel, reopen or file an Issue by its own words. A write gets the owner's token only through the
  tailnet's proxy. **A new write goes through the Issue, never onto that list.** `docs/operations.md` "The Console listener".
- **Work repos hear the owner, and the lead of his Issue speaks for him** (NL18: no `project.yaml`, or `work: true`): a lead's
  signal for one is filed or joined like any agent's; outside text and machine sources are refused. The read token never sees
  their words (`read/surface.ts`). Their text may go to agw (NL22).
- **The door** (`apps/door`) holds only `FACTORY_DOOR_TOKEN` and takes the repo from `factory.door_routes`, never the payload.
- **Hooks: spool first, then post.** `factory hook` exits 0 whatever happens (one exception: the Stop send-back exits 2) and keeps
  stdout empty (one exception: a lead's post-compaction `session-start` prints one re-read line), because Claude Code
  injects a hook's stdout into the session. Its import rule: `scripts/boundaries.ts`. `session-start` also puts
  `integrations/claude-code/bin` on the session's PATH (`docs/architecture.md`, GitHub's budget).
- **One contract.** Request, response and event shapes are zod schemas in `packages/contract`; the server and the CLI parse
  with the same one (a body that does not parse is exit 9).
- **Migrations** (`apps/server/migrations/NNNN_words.sql`) are expand then contract, and never edited once applied (a checksum
  refuses it). A number is used once.
- **Settings:** secrets in `.env*.tpl`; non-secret settings in `~/.config/factory/env`, allow-listed by `scripts/env-file.sh`.
- **A request's `check`** is a shell command the server runs: never settable by `machine`, `signal` or `read`. A steward's
  Errand stores no check and no command, only their words (`asWordsOnly`).
- **The throughput epoch** (`config/throughput.json`): no read counts a sample before it; a bad file stops the start.
- **Hygiene probes** are one catalogue: `packages/contract/src/hygiene-catalogue.ts`.
- **Heartbeat names** on `GET /health` (`ok`, `reason`, `tickAt`, `queueMovedAt`) are read by a pusher outside this repo:
  do not rename them.
- **State words stay off screens:** `scripts/vocabulary.ts` and `scripts/retired-words.ts` fail on them.
- **The README is six pictures with a paragraph each,** under 1,500 words and with no fenced block; `make docs-check` holds that (`scripts/readme-check.ts`).
- **Pictures are hand-written SVG in `docs/pictures/<name>.svg`** on class names, no colour and no font. `bun scripts/pictures.ts` writes the `.light.svg` and `.dark.svg` files (never edit those); a page shows the pair as `<picture>`; `docs-check` fails on a stale file and on a Mermaid fence in tracked Markdown. A label that names a state, outcome, count, reason or loop carries a `data-*` marker, and `--check` holds it against the contract's lists (`scripts/pictures.ts`).
- **The guide is one page per README picture, `running.md` and a generated reference.** A list lives in the reference
  (`docs/guide/reference/`, written by `bun scripts/guide-reference.ts`, with the README's sections on the start page)
  and a page links there. A box leads to its section by `<a data-to="page#section">` in the picture's SVG source.
- **A guide page names a file,** never a line or a quoted block of code: `scripts/guide-links.ts` fails a line anchor.

## Validate and ship

`make check-fast` is the lead's check: everything of `make check` that is not a test run, then the unit tests of the files
the branch changed. Outside CI it first applies `oxfmt --write` (commit what it reformats) and runs `make check-quick`
(generated files, docs, screen words; 2 s), both before it asks for a slot. A bare `bun test <files>` gets the load-scaled
timeout from `bunfig.toml`'s preload (`--timeout` has no effect, `TEST_TIMEOUT_MS=` does); give more than a few files
`--parallel=4`. CI runs the full gate sharded.
`make check` (the whole gate, minutes in a test slot: `factory slot run`; "queued for a test slot" is a wait, not a hang) runs
locally only for a change to the test layout, the Makefile or CI itself. Reproduce one CI failure by running that suite alone
in a slot. Tiers and slot rules: `docs/operations.md` "Check tiers" and `docs/project.md` "Check tiers".

Changes land through a pull request (`project.yaml` `ship:`), conventional commits, no AI attribution. A lead lands with
`factory land` (before queueing: rebase, review check, push, the pull request opened when missing, CI and the repo's `make merge-guard`, so a refusal holds no window, and the wait rebases again whenever the branch moves and re-checks the review; then the merge lock, rebase, review check, push, one confirming CI read, `make merge-guard`, merge). `--base <branch>` (or a pull request aimed at another branch) lands a fix on a non-default branch, and `issue ship --base <branch>` ships it; `--allow-red` is for the one change
that fixes a red master. `make deploy`, `make rollback` and `make verify` act on the mini only (`DRY_RUN=1` prints the plan,
`FACTORY_REF=<branch>` proves a branch live before it merges). Refusals and deploy variables: `docs/operations.md` "Merging" and "Deploy".

## Where to look

- Layers, the Issue machine, signals and triage, loops and agw, API and CLI, perimeter, what is not built: `docs/architecture.md`.
- A word, an event, a wait and its exit: `docs/language.md`. Why a rule exists: `docs/decisions.md`. Open work: `docs/plan.yaml`
  (the server files its rows as Issues). Writing a plan file: `docs/plan.md`; a `project.yaml`: `docs/project.md`.
- Before changing the Console listener, the CLI's credentials, the merge window, a deploy variable or a CI job, read `docs/operations.md`.
- Why a lead is briefed as it is: `apps/server/src/domains/leads/brief.ts`. What a reviewer treats as failure: `REVIEW.md`.
- Client pieces (Herdr glance mod, hook entries, the OpenCode lead plugin, `rd`'s contract, Hermes `fleet` skill): `integrations/`.

Update this file with the code it describes; a detail that is in the code or in `docs/` is deleted here.

<!-- basalt:begin 3.0.0 -->

## basalt-ui (managed — do not hand-edit)

Placed by `basalt-ui init`, refreshed by `basalt-ui sync` (`--check` gates drift in CI); edit `DESIGN.md`, not this block.

**Stack** (profile `parts`): `tokens` is CSS only; `site` is `basalt-ui/static` parts rendered to static HTML with no client JavaScript, wired by `basalt-ui/astro`, with the lint preset and these rules; `bridge` adds Tailwind 4, `cn`, the lint preset and these rules; `parts` adds `basalt-ui/ui/*` and the page, card, control, table, chart and content composites; `app` adds `basalt-ui/shell` and the router. Color is a `BASALT.*` token or a series color, never a literal.

**Precedence** (highest wins): consumer `DESIGN.md` > the `basalt-*` rules below > the `basalt-*` skills > any other skill or general design advice. Each rule bullet ends in the lint id or type that holds it, or sits under `not guarded:`; skills are procedure, not law.

**Rules** (one file each; Claude Code loads each by its paths; any other agent reads the rule whose paths match a file before it edits that file):

- `basalt-charts` (`apps/console/src/**`): `.claude/rules/basalt-charts.md`
- `basalt-page` (`apps/console/src/**`): `.claude/rules/basalt-page.md`
- `basalt-state` (`apps/console/src/**`): `.claude/rules/basalt-state.md`
- `basalt-tokens` (`apps/console/src/**`): `.claude/rules/basalt-tokens.md`
- `basalt-ui` (`apps/console/src/**`): `.claude/rules/basalt-ui.md`

**Before guessing an import**, read `node_modules/basalt-ui/docs/<name>.md` (`basalt-ui doctor` prints where it is installed). Primitives are `node_modules/basalt-ui/src/ui/<name>.tsx`, or `src/components/ui` once ejected. A missing export is a recipe in `docs/recipes/`.

**Which part.** `basalt-ui docs <Name>` prints one part's doc; `basalt-ui parts --json` lists every part with when to use it, when not, what to take instead and its import. A shape over data starts at the one form table, `.claude/skills/basalt-design/references/encoding.md`; every part is also one line in `references/parts.md` beside it.

**Skills and subagent** (skills in `.claude/skills/` (Claude Code); invoke one by name, or open its `SKILL.md`):

- `/basalt-design`: build or restyle a screen: question first, then the form, then the marks, then a look at 1800 and 390 wide. Reads `DESIGN.md`; its Direction is never yours to write.
- `/basalt-charts`: any chart, sparkline, heat grid or data mark, and a list that follows a chart's focus; load it together with `/basalt-design`.
- `/basalt-app`: set up, upgrade or migrate the app (`init`, `doctor`, `sync`), wire the shell, the router or a live query.
- `basalt-design-reviewer` (subagent, `.claude/agents/basalt-design-reviewer.md`): scores a `basalt-ui shot` out dir per component; run it after every round, never on your own work. Without it, say "reviewer not run".

**Run the local bin** (`./node_modules/.bin/basalt-ui` or a package script), never `bunx`, `init` included: install `basalt-ui` first, then run `init` once from the local bin. In a workspace: the app package's `node_modules/.bin/basalt-ui`. Run `bun run check` before reporting done.

**The edit hook.** `.basalt/hook.mjs` lints each edit in Claude Code as it is written and refuses an edit of a managed file. `bun run check` is the gate.

**Never `shadcn add` a primitive basalt ships.** Eject it (`basalt-ui eject <name> --reason`) to change it.

**Where no part fits**, climb the ladder (`.claude/skills/basalt-design/references/ladder.md`): a shipped part, a typed seam, a frame built from the card parts, then a report that names what you built in its place. Every lint rule holds on each step. **A defect in basalt-ui** (a documented export missing, a rule that refuses a legitimate shape): tell the person, with an issue drafted for the package's tracker (`bugs.url` in `node_modules/basalt-ui/package.json`) that holds the minimal reproduction (the smallest file, the command and what it printed); they decide whether to file it. Never patch it locally: no edit under `node_modules`, no local copy of a part, no waiver standing in for the fix.

**Overrides.** Restraint over any push for a bold aesthetic: neutral by default, the single accent spent only when earned. Basalt charts over general charting advice: compose `CartesianChart` or a shipped kind.

<!-- basalt:end -->
