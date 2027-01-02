# project.yaml

A repo tells the factory how it ships in one file at its root, `project.yaml`. The factory reads it from the default
branch, so a change counts once it is merged. Every key is typed: the schema lives in
`packages/contract/src/project-file.ts`, and the JSON Schema, the editor hover and the key reference at the end of this page
are generated from it. A repo without the file is a work repo: no deploy, ship by push, no cap on leads, and it hears the
owner only. A repo that must not carry the file (colleagues review every PR) uses a host-local one: see "A host-local
file" below.

## A new repo's file

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/jkrumm/software-factory/master/schema/project.schema.json
apiVersion: factory/v2
name: my-repo # the repo's directory name (a lead's clone: the name of its hub/<name>.git origin)
deploy:
  mode: make # `make deploy` releases it; the Watch runs `make verify`
  targets:
    - { name: mini, host: mini, verify: make verify } # host mini: hygiene judges the mini's run rules
  hold: 10m # the deploy finishes after the push; watch 10 minutes before done
ship:
  - { via: push }
signals:
  github: { author: jkrumm, since: 2026-11-17 } # the owner's new GitHub issues come in
```

`apiVersion` and `name` are the only required keys. Everything else has a default that is right for a repo that deploys
nothing and ships by push. Add a key when the repo differs, with the reason in a comment beside it: the comment is how
the next reader learns why the value is not the default.

## Check it before you push

- `factory project check [file]` checks a file offline (default `project.yaml`, `-` is stdin). An error names its line
  and column and exits 2; the factory would refuse that file and keep the last valid one. A warning exits 0 and names:
  a retired key, a `make <target>` the Makefile beside the file lacks, a check script its `package.json` lacks, a `name` that is not the repo's (its directory's, or what a `hub/<name>.git` origin names), and a
  comment that cites a document that does not exist. Three more name what the file leaves unsaid or contradicts: a
  `doctor` target the Makefile defines but `doctor` does not name; a `verify` target the Makefile defines while the
  mode deploys and no `deploy.targets` entry says `verify: make verify`; `deploy.targets` listed under `deploy.mode:
  none` (the default), where nothing deploys and no target is ever verified; and a constant set without its reason
  (`leads` below the default, `slots.run`, `budgets.*`) that has no comment on its line, the line above or its
  parent key's line; and a `leads` below the default whose comment names a resource the factory already holds (a merge
  window or deploy queue, with a pointer to `factory merge-lock` or `deploy-lock`; disk) or says no reason was recorded.
- `factory project schema` prints this page offline; `--format json` adds the JSON Schema.
- `factory project check <file> --repo <dir>` judges a file that lives outside its repo (a host-local one) against that
  checkout's Makefile and directory name; without `--repo` the Makefile is looked for beside the file.
- `factory project sync --fetch true` reads the merged file now; `factory project show <repo>` prints what is in force,
  with `projectError` when the file on the default branch does not parse.
- A broken file files one Issue per content. The exception is the factory's own `project.yaml` changed by a commit the
  running release does not hold (a new key merged, not yet deployed): the sync lists it as broken and files nothing; the
  release that holds the commit files it if it still does not parse.

## A host-local file

A team repo whose colleagues review every PR should not carry factory config, and a gitignored file is invisible to the
factory (it reads the default branch). For such a repo the owner keeps the same file on the host instead:
`<projects dir>/<repo-name>.yaml` (the name as `name` below reads it), the directory being `FACTORY_PROJECTS_DIR` (default
`$HOME/.config/software-factory/projects`, `docs/settings.md`). Same schema, same checks (`factory project check <file>
--repo <repo checkout>`), same keys in force: `ship`, `leads`, `lanes`, `checks`, `doctor`, `deploy`.

- **Only for a repo with no committed `project.yaml`.** When both exist the committed file wins, and `factory project show`
  names the ignored local one in `projectWarnings`.
- **`source` is `local`** in `factory project show`. Edits are picked up by the next sync (the planning pass, or
  `factory project sync`); deleting the file puts the repo back on the defaults. A local file that does not parse keeps the last
  valid content and files the same broken-file Issue, naming the host-local file.
- **A local project is always a work project:** the read token never sees its words and it hears the owner and the lead of an Issue only, whatever
  `work` says. It is the one class of repo the owner does not alone own, so the safe reading is fixed. The weekly hygiene
  sweep and the fix-causes loop, which read committed documents, skip it, unless its file names probes under
  `hygiene.only`: then the hygiene pass runs those probes alone (NL78).
- **The first Issue files its setup.** When an Issue is filed for a repo that only `FACTORY_REPO_ALLOW` admits (a repo of
  another organisation, not under a source root) and whose project is in force from the defaults, the server first files
  one setup Issue in that repo (once per repo, key `setup:<repo>`) and puts the filed Issue after it. The setup lead reads
  the repo and writes the host file (`work: true`, ship by pull request, deploy `none`, the rules found; practice-only
  rules in `<repo>.rules.md`), never `merge` or `accounts`, and closes `done` with no commit. It refuses nothing: a setup
  closed without a file releases the edge and the Issue runs on the defaults. An Issue filed `--alone`, or an incident, files none.
- **A lead may write it, never commit it.** It is a host file outside every repo. `merge: factory` in it is the owner's standing entry that the factory merges there (the admin-merge list of the dotfiles hook `review-bypass-guard` names the same repos).

### A home project with member repos

A host-local file can list member repos, so one project around a "home repo" (a thin repo whose git-ignored `repos/` holds clones) covers all of them.

```yaml
members:
  - { path: repos/some-service, merge: person, dependabot: factory }
```

- `path` is relative to the project's checkout and must stay inside it, links followed, or `factory project check` refuses it. `merge: factory|person` (default `person`) covers ordinary changes. `dependabot: factory|person` (default: same as `merge`) covers pull requests GitHub names `app/dependabot` the author of, never judged by branch name. A committed `project.yaml` with `members` is refused.
- With `hygiene: { only: [dependabot] }`, the probe asks GitHub for the home repo and every member (with the work account for a work project). Each repo gets its own finding (`dependabot`, `dependabot:<path>`) that heals by itself. An unreadable member makes a failed run that names it, and the others are still judged.
- `factory land` in a member's checkout or worktree follows its entry only if the member has neither a committed `project.yaml` nor its own host-local file. Where the forge wants a review, a `factory` merge is an admin merge, only on green CI (`--no-ci` is refused).
- With `merge: person, dependabot: factory`, land each Dependabot pull request by itself: `gh pr checkout <n>`, then `factory land --pr <n>`.
- Ship evidence: `factory issue ship --repo <member directory name> --commit <sha>`.

## The editor

The first line of the file names the schema; yaml-language-server (the YAML extension of VS Code, Zed, Neovim, the
JetBrains IDEs) then completes keys, shows each key's description and consumer on hover and marks a typo or a retired
key:

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/jkrumm/software-factory/master/schema/project.schema.json
```

This repo points at its own copy instead, `# yaml-language-server: $schema=schema/project.schema.json`, so a schema
change is checked against the file in the same branch. Another repo adds the URL line above in its own change; the
factory never edits another repo's file. `factory project schema --format json` prints the schema of the installed
CLI, for a tool that must match a running release rather than master.

## Choosing the values

- **`leads`**: leave it out. Unset is 64, no cap beyond the host's memory, load and the accounts, which already
  decide what runs (NL32). State a lower number only for a resource the repo cannot share and the factory does not
  model, with the measured number behind it. Not a reason: a merge window (`factory merge-lock` serialises it and a lead
  that waits costs the host next to nothing), a deploy queue (`factory deploy-lock`), disk (admission fits the learned size of a
  worktree, build output included, against the free disk), "it is a small repo" (a lead kept out of a host with room costs more than a rebase).
  `factory project check` warns on those comments (a merge window only where a change lands by `ship: via: pr`) and on "no reason was recorded". The cap is the owner's setting:
  no loop files a signal to change it. While it keeps Issues queued, the weekly retro lists it
  under "Owner's settings" in its Report (NL57). Where the repo has a places count, it is the ceiling of it
  ("Places" below).
- **`lanes`**: for a kind of row that is heavier than the rest of the repo. `{apple: 1}` lets one Apple row run beside
  any number of others. A row or Issue names its lane (`lane: apple`); an undeclared lane limits nothing. "Lanes" below
  has the rules.
- **`checks`**: when the full gate is too heavy for every lead to run locally. `{ fast: make check-fast, full: make
  check, ci: true }` has a lead run `fast` and rely on CI's run of `full` on the pull request head; `merge-guard` still
  demands that run green. Without `ci`, the lead runs `full` once before the first push. "Check tiers" below has the rules.
- **`env`**: switches the repo's own tools read in every lead's session (`env: { ORB_FORMAT: json }`), exported when the
  lead starts and again when a dormant one is resumed, so a change reaches leads started after the project syncs. Only
  what a CLI of the repo needs to behave for an agent; the file is public, so never a secret, and a name the factory or
  the host owns (`FACTORY_*`, `CLAUDE*`, `PATH`, `HOME`) is refused. A value is a quoted string: `1` and `true` are errors.
  A work repo's lead also gets `GH_CONFIG_DIR` from the host's `FACTORY_GH_CONFIG_DIR_WORK`, so `gh` and `factory land`
  run as the work account; a `GH_CONFIG_DIR` of the project's own `env` wins.
- **`steps`**: one entry per step the Makefile runs through `factory slot run --name "<project> <step>"`, keyed by
  `<step>`. A lead's own label runs as the step in full where the whole command is `make <target>` with that step's
  target and only assignments named in its `vars`; any other command under it is learned and never taken as `remote: true`. Where the label names a step that runs another target, the call is the step declared with its target, else `<project> make <target>` with no step's rule.
  Entry: `{ make: test, needs: [git], remote: true, carry: [packages/x/dist] }`. `remote: true` is the repo's word that the step passes in the step image, so a step host is preferred for it. Unset, the step is learned on trial; `remote: false` keeps it on the mini for good. The rules and figures: the row `steps.<name>.remote` below and "Steps off the mini" in `operations.md`. Set `true` only for a
  step that passes in the step image: Ubuntu 24.04 with git, jq, make, shellcheck and Node (the mini's versions), the bun of `packageManager` and the PostgreSQL 18 server
  binaries (`initdb` and `pg_ctl` on `PATH`, `PG_BIN_DIR` set, so a step starts a private cluster in its container as it
  does on the mini; no cluster runs and no `needs` word is declared for it), the install with the network and the step
  without it. Green on `ubuntu-latest` is not that proof, because GitHub's image has Chrome,
  more tools and a network. A step that needs more names its own `dockerfile` (built on the host, no build context). Its
  container runs as the host's user, never root: what the image installs and a step writes to again (a tool cache such as
  `PLAYWRIGHT_BROWSERS_PATH`, whose installer takes a lock there) must be writable by any user. `needs` keeps
  a step home for `mac`, `apple`, `secrets` and `services`, and opens the network for `network`. `carry` is the build
  output the step reads that `.gitignore` leaves out. `vars` names the variables the step reads (`UI_SWEEP=1 make ui` reaches
  a step host only as a named one), and `returns` the files or directories it writes that the caller reads, so a
  screenshot or a baseline lands in the worktree as after a run on the mini ("Steps off the mini" in `operations.md`). The step gets `FACTORY_STEP_CORES` and `FACTORY_STEP_MEM_MIB`, so
  it can size itself. **`CI=true` is set in a step's container**, also when the step is a lead's own local check, and it stays:
  repos rely on it there (a missing tool fails instead of skipping; Chrome drops its sandbox, which it cannot start in the
  container). `FACTORY_STEP_CORES` is set in that container and not on GitHub, so work meant for CI alone (every
  test, a time limit) keys on `CI` without it: in a Makefile `$(if $(FACTORY_STEP_CORES),,$(CI))` is empty on a step host and
  is what such a condition tests instead of `$(CI)`. A step on the mini keeps
  the caller's environment, where a lead has no `CI`. A step that compares screenshots or times an animation against
  figures taken on the mini names `platforms: [linux/arm64]` alone (with its `dockerfile`): an amd64 host then never takes
  it, and a host of the mini's architecture still may. A red on the step host is confirmed on another step host that takes the step then, else on the mini (`operations.md` "Confirming a red"), before anyone sees it, unless the step's last 8 judged reds there were red on the mini too (`operations.md` "Trusted red"; `slot run --confirm` runs it anyway); a green on the mini keeps the
  step off that host for an hour, for that branch only; once a second branch or the default branch disagrees, for every branch, doubling up to 7 days (`operations.md` "Bench"). Which host it ran on, its wait and its cost are in Capacity's "Steps by host".
  A run under another label that names one step among its words (by its name or
  its `make` target) counts as that step, and takes its needs and `remote: false` but never its `remote: true` (a `make <target>` call is judged as above).
  **The short form.** `steps.defaults` is not a step: `image`, `platforms`, `network`, `git` and `bun` there apply to
  every step that sets none of its own. `image` is `dockerfile`, `network: true` and `git: true` are the `needs` words,
  `writes` is `returns`, and `where: mini` with a `why` stands for `remote: false` and the needs `mac`, `apple`,
  `secrets`, `services`. A step that says one thing in an old and a new word is refused with the line to write. A step the file does not name takes `steps.defaults` too, when it sets any, and is learned like one that says nothing about `remote`, browser steps beside it or not. Without them, a step the file does not name stays on the mini where another step needs `mac` or `browser`.

  ```yaml
  steps:
    defaults: { image: tools/step-image/Dockerfile, platforms: [linux/amd64, linux/arm64] }
    static: { make: check-static, git: true, remote: true }
    unit: { make: test, needs: [browser], network: true, remote: true }
    matrix: { make: matrix, needs: [browser], writes: [shots], remote: true }
    sim: { make: sim, where: mini, why: needs the iOS simulator }
  ```

- **`deploy.mode`** and **`hold`**: `make` when the lead's `make deploy` releases it and `make version` reads the live
  sha (it is run with `FACTORY_COMMITS`, the shas the gate asks about, so a repo that deploys in parts can answer
  with the newest of them when what they change is live); `auto` when the push itself deploys (CI, Vercel, RollHook), so the Watch never asks for `make version`; `none`
  when nothing the factory can run deploys it. `hold` is how long the Watch waits after the ship before it verifies (one green run then ends it):
  `0m` for a synchronous `make deploy`, the length of the pipeline (`10m`) for an asynchronous one.
- **`ship`**: `- { via: pr }` for a repo whose changes land through a pull request; the Watch then expects CI on the
  head. One rule is enough: the factory reads only whether any rule says `pr`. Left out, the server reads `push`, but
  `factory land` asks GitHub whether the branch takes pull requests only (`docs/operations.md` "Merging").
- **`views`**: globs of the files that draw what a user sees (`[App/Sources/History*.swift]`). A ship whose landed
  commits change one of them takes `--picture <file>`, or `--no-picture "<why>"` (1 to 300 characters), else it is
  refused with the path named. A picture the store then leaves out still counts; a repeat of an accepted ship is not
  asked again. Name views with wildcards, so a new file of the same view is covered. Left out, no ship is asked.
- **`hygiene`**: the weekly pass runs every built-in probe and the repo's `make check`. `only: [dependabot]` sweeps the repo for
  those opt-in probes alone, with no check, no document judgment and none of its documents read; it is the one way a work or
  host-local repo is swept (NL78), and without it those stay skipped. Switch one off only with a
  reason (`skip: [{ probe: browser, reason: … }]`, or `check: false` with `reason` when `make check` needs a lab this host
  lacks). One finding that stays on purpose is waived by its exact key: `waive: [{ key: "links:docs/a.md", reason: … }]`
  (an `until: YYYY-MM-DD` ends it after that day); add the repo's own read-only checks as `probes: [{ name, target }]`, each a Makefile target. The dependency
  refresh's bar and the days after which a repo is idle have defaults (`docs/hygiene.md`); `deps` and `idleAfterDays`
  change them for one repo, with a `reason`. A dependency version the repo cannot take (a library it builds on does not
  support it yet) is recorded as `holds: [{ name: postgres, version: "4", reason: … }]`; an installed package's exact
  peer dependency needs no entry.
- **`doctor`**: `make doctor` when the repo needs something on the host (a toolchain, a simulator, a mounted volume)
  that can go missing. While it is red no lead of the repo is admitted, so it must be read-only and take seconds. Mark a
  failing line `MISSING`, `FAIL` or `✗` (its `fix:` line under it) so the queue's words open with what failed. Red for
  30 minutes with an Issue queued, it files one Issue to fix it (self-watch `doctor_red`), which alone starts despite it.
- **`signals`**: `github` brings the repo's GitHub issues in (the label, and every issue `author` opens after `since`),
  `launchd` a crashed LaunchAgent. A red check on the default branch needs no entry ("The default branch's checks"). Uptime Kuma and HyperDX alerts
  are routed by the door's registry (`factory door route-set`), not by this file.
- **`merge`**: who merges a change of the repo: `factory` (the lead lands it, by an admin merge where the forge wants a
  review) or `person` (a person approves and merges it). Unset: `person` for a host-local file, `factory` for a
  committed one (`projectMerger` in the contract). Set it in a host file once the owner's standing entry says the factory
  may merge there. `factory land` reads it (`docs/operations.md` "Merging"): `person` always lands by pull request and, once the head is green, waits for the request's approval without holding a merge window; `factory` merges, and with `merge: factory` written in the file (not the unset default; a committed file counts as the default branch has it) as an admin where the forge wants a review (`REVIEW_REQUIRED`). The lead's brief names it.
- **`accounts`**: the Claude accounts (`me2`) that may work in the repo, up to 8. Unset: every account. Admission picks
  only among them, and a lead whose account ran out moves only to another listed one. With no listed account free the
  Issue waits (`window`) until the first listed one opens; it is never moved off the list and nobody is paged. A name no
  reading carries is said in the wait's reason and in the project's warnings. The account is a setting, not a secret: which
  account works where is the host file's entry.
- **`rules`**: up to 8 paths of the repo's own rules, in the repo (`docs/rules.md`) or absolute on the host, so the rules
  are a key a lead's brief can quote and not a comment. The lead's brief lists them.
- **`about`**: the project's one public record: name, short and long description, state, links, packages, topics and facts.
  Optional; a record is complete or the file is refused. `line` starts with what the project is, without an article, a verb or
  its own name. `parent` and `uses` hold other projects' `name`; whether such a project exists is not checked here. It is refused
  beside `work: true`: a work repo is not described in public.
- **`work: true`**: a repo of another organisation the factory builds in. The read token never sees its words, and it
  hears the owner and the lead of an Issue only.

## A job that must outlive its lead

A job that a lead starts and that must outlive it has to be started detached from the lead. From 5 minutes after the attempt closes, at its next pass (every 5 minutes), the reaper sends SIGTERM, then SIGKILL, to each process that carries its `FACTORY_SESSION` or stands in its removed worktree. A release or upload counts like a forgotten browser, and the repo is told nothing.

A job that is meant to run on is started so:

- **No lead variables:** Spawn the job with `env -u FACTORY_SESSION -u FACTORY_TOKEN -u FACTORY_ROLE` where its starter (a `make` target, say) spawns it, so its children inherit none.
- **A directory outside the worktree:** Use the main checkout or the job's own data directory, for script, build tree and log too. You need this and the unset variables: macOS shows no environment for `/bin/bash` and other system programs, so their directory alone decides. A program that shows its environment is ended by the variable wherever it stands.
- **Its own session:** Use a runtime's `detached` spawn (macOS has no `setsid` command), so closing the lead's terminal does not take the job.
- **A lock and a deadline:** Give the job its own, because nothing else ends it or stops a second one.
- **A result someone reads later:** Write an exit code to a file, or publish a release. No lead is told when the job ends.

## The default branch's checks

The GitHub poll reads the checks of the default branch's head for **every project but a work one, by default**, with or
without a `signals.github` block. A red check is filed as an incident, and that Issue is the one that fixes the red
line; it heals when the check turns green. `signals: { github: { checks: false } }` turns it off (the block also reads
the repo's labelled GitHub issues). A repo with no CI files nothing. A work project is never read.

- **A private repo.** A fine-grained token may not read its check runs (403), so the poll reads the jobs of the head's
  workflow runs, the newest run of each workflow and event (a scheduled run on the head counts like a push); a job has
  its check's name and states its workflow's. Commit statuses are read beside them where the token may read those (else
  one log line, and they are unseen). A check run no workflow made is unseen there. A refusal is remembered until the
  server restarts; a rate limit's 403 is not one. The CI read of a ship and of the Watch reads a commit the same way,
  but gives no verdict where the commit statuses are refused.
- **A check only a hand dispatch runs.** Its check run exists on the sha it was dispatched at, and a release's own commits
  skip CI, so the head never carries it again. For an open subject with no check of its name on the head that says anything (a skipped, cancelled or neutral run does not count), the poll reads
  the newest run of each workflow on the default branch, open or not, by the jobs it has finished (a job is judged by its own conclusion, never its run's state): a green there and no red heals it, a red keeps it
  down. Where none of those ran a job of the name (a push proven by its pull request skips the matrix), up to 30 runs of
  each workflow are read back and the newest that ran it speaks. A commit status the head does not carry heals the same way from the newest of the last 10 default-branch commits
  that carries its context: green heals, red or pending keeps it down, and a check run carrying it keeps it down and
  never heals it. A subject whose name a head check says something of is judged by the head alone. A full page of 100 workflows heals nothing (one
  log line): a workflow beyond it may have the name red.
- **The weekly `check` probe** is skipped where the watch stands for it: the file says `checks.ci: true`, or asks for
  the watch (`signals.github.checks: true`). A repo with neither keeps the probe, since the watch sees only what CI runs, unless it has a `batch:` block and the watch is on: the watch then reads that batch run's red, so the probe is skipped too (a work repo keeps it: the watch does not read it).

## Places

A project that lands by pull request (`ship: via: pr`) has a **places count**: admission and a resumed lead take the
smaller of it and `leads:`, so the repo runs what its merge window clears. A queued landing with a light session is not held by it (NL87). A push project has one only while its merge
windows are slow: at least five merged windows in the last seven days and a mean hold of 5 minutes or more over the last
24 hours. It starts at the leads it runs then (never under 2 or above `leads:`) and is dropped once that 24 hour mean is
under 5 minutes, or no window merged in that time.

A pull-request project's count starts at 2. Every count is judged once an hour on the merge windows of the last seven days: the median wait (request to acquire) of the last five merged windows against a **turn**, the mean hold of the merged windows held 2 minutes or longer (a window entered green takes seconds, one that waits for a CI run takes longer, so a median would flip between the two). A repo with no such window in the seven days judges against the mean hold of all merged ones. The mean hold of all merges still reads a push project's slowness (`slowPush`, `pushStart`).

- Waits under a quarter of a turn, and since the last judgment the count kept a queued Issue out: two more.
- Waits under one turn with that: one more.
- Waits over two turns: one less.
- Fewer than five merges in the seven days: never one less, one more when an Issue wants a place.
- Never under 2 or above `leads:`. A fix keeps its one place beyond, and no running lead is touched.

An Issue wants a place when the repo is at its count and `leads:` would take it, whatever the host says (boot, load,
memory, disk, test line, lead aim). A drain, a red doctor, a full lane or closed account windows still mean it does not.

`factory read project-page <repo>` shows the count with the time and reason of its last step, and a `claim` refusal
names it.

## Lanes

`leads: N` caps the leads in a repo; a repo that states none has no cap beyond the host (64, the bound), because memory,
load and the accounts already decide what runs; a pull-request repo, or a push repo with slow merge windows, also has its places count below that ("Places"). When to state a lower number: `leads` under "Choosing the values". Work inside one repo is also not equally heavy: server rows are cheap, an Apple row
runs xcodebuild and a simulator on the one mini. Give each kind of row a `lane` and cap the heavy lane in the repo's
`project.yaml` (a lane's `leads`, like the repo's, is at most 64; a larger value is clamped, with a warning in `factory project show`):

```yaml
leads: 2
lanes:
  apple: 1
```

With that file, two rows in lane `apple` and one without a lane run as: one apple Issue and the lane-less Issue start
side by side, and the second apple Issue stays queued until the first closes. The queue order (`factory queue order`) and
`factory issue show` say so, the lane before the repo's claims: `lane apple is full (1 of 1): Issue 643`. `factory issue new --lane apple` sets the lane on a
hand-filed Issue; `factory project show` lists the project's `lanes` and `factory issue show` the Issue's `lane`.

- **Scope is the repo.** A lane's cap counts the leads of that lane in the one repo whose `project.yaml` declares it. The
  host-wide Apple toolchain is already serialised by the shared Apple slot (`factory slot`); a lane keeps the second
  Apple lead from building cold in its own worktree while it queues for that slot. Another repo's Apple leads are not
  counted, so each repo states its own cap; a host-wide lane would couple one repo's file to another repo's admission.
- **A lane reserves no host memory.** A heavy step takes its memory where it runs: a test slot fits the step's learned
  peak against the free memory before it starts. What is no slot step is bounded by the lane's `leads`.
- **An undeclared lane is unlimited** within `leads`. A row naming a lane the project does not declare is a plan
  **warning**, not a broken plan; the lane then limits nothing (a typo is visible in `factory project show`).
- **What counts as running:** a lead holding its claim, except in its Watch (it builds nothing, so its place is free), and a resumed lead working without one. A lead waiting on a
  Decision, a review, an Errand, a timer, a dependency or the owner's pause has given its claim back and its lane place with it, so another
  lead of the lane may start meanwhile; when the wait ends the lead takes its lane place back before it is told, and
  waits (like for a repo claim) while the lane is full.
- **A fix is never held by a lane** (an `incident` Issue has its own place beyond `leads`; production is red).
- A lane is a cap, not an order: it never replaces `after`, and a row that needs what another shipped still says `after`.
- The lane is fixed when the Issue is filed. An adopted row (`issue`) has no `lane`.

## Check tiers

`checks:` in `project.yaml` splits the gate, so that a lead does not run locally what CI runs again on the head:

```yaml
checks: { fast: make check-fast, full: make check, ci: true }
```

- **`fast`** (required): what a lead runs locally once before its first review and again after its last fix (format, lint,
  types, scans, the unit tests of what the branch changed). **Every heavy part of it runs inside a `factory slot run`
  step**, build and pack test as much as the tests: a part left outside runs in every lead of the repo
  at once, and no slot, cores fit or load tripwire sees it. Slot each part, not the whole target, where one part already
  is a step of its own (a nested `slot run` takes no slot, name or step host of its own). The static checks (format, lint, types) are the exception: `make check-fast` runs `make check-static-steps` under a `factory slot run` of its own, on a step host or in a mini slot as placement picks (`scripts/static-steps.sh`), so no lead wraps them by hand. Where the check slots its
  parts itself, say **`ownSlots: true`**: a lead's `factory slot run -- <that check>` then takes no outer slot, so each part is
  still queued and placed on its own (read from the worktree's `project.yaml`; a check chained with ` && ` matches only
  as the whole string). **`full`** (default `make check`): the complete gate.
  **`ci: true`**: CI runs `full` on the pull request head, so the lead relies on that run; hosted runners for a public
  repo, `runs-on: [self-hosted, vps]` for a private one (never the self-hosted runner for a public repo), sharded with a
  matrix where the suite allows. In a push repo `factory land` checks a head its rebase moved with `fast` too, since CI
  runs `full` on the push (the workflow must trigger on a push to the default branch; the tier is read from the default
  branch's `project.yaml`; with no workflow file, or on another base than the default branch, with `full`). A command is `make <target>`, `npm test` or `<npm|bun|pnpm|yarn> run <script>`, several
  joined by ` && ` (a repo with no Makefile: `full: npm run typecheck && npm test`): the brief quotes them as data, and
  `factory land` runs `full` step by step, with no shell, where no CI proves the head (a push repo's rebase, `--no-ci`).
- **`ciWorkflow`** (default `ci.yml`): the file name of the repo's CI workflow in `.github/workflows`. `factory land` waits for the run of that
  workflow on the head and passes the name to `make merge-guard` (and `make merge-disjoint`, where the repo lets a disjoint rebase merge
  without a second run: `docs/operations.md` "Merging") as `MERGE_GUARD_WORKFLOW`, so all judge the same run. The red default branch is read from the same file; where a push to the default branch does not start it (its check runs inside a deploy workflow), every workflow a push does start is read instead. A repo whose project file names none (or `ci.yml`) and holds no `ci.yml` but exactly one
  workflow file uses that file; with several, set it. Set it where the workflow is not called `ci.yml` and the repo holds more than one; a branch landed with `--base` whose CI has another name sets it in its own committed
  `project.yaml` (`land` refuses, naming the missing run, 3 min after every check passed without one).
- **`batch`**: With `batch` in project.yaml, the server runs every test on the default branch once for many landed changes; without it, never. It starts `.github/workflows/<workflow>` (`batch.workflow`, default `full.yml`; with `batch.inputs` besides `sha`) on the newest commit after `changes` landed changes (default 10), once the oldest untested one has waited `after` (default `60m`), or at once when a red check's repair lands. A plan with `release: together` has its changes wait for its last row instead (`docs/plan.md`). A push or merge counts as one change, unless it touches only plan files, or, with `batch.paths`, no file of those globs: such a change counts as tested without a run, and `green` moves over it. The Watch closes no landed change without a run of its own before the first full run that holds it is judged, for at most `after` plus an hour. With `batch`, `factory land` also merges a clean rebase without a second CI run, unless `merge: factory` is stated (`docs/operations.md` "Check tiers"). The batch workflow must take the input `sha` and name its run exactly `CI full run of <sha>`, which records the tested commit. It may also run for pushes and pull requests (`ci.yml`): there only a run started by `workflow_dispatch` under that name is a batch run. To have a red run named for the change that broke it, the repo also holds `.github/workflows/cause.yml`: inputs `sha`, `batch` and `files` (test files, or `static`), run name `CI cause run of <sha> for <batch>`, one job `cause run` with the steps `static checks`, `unit tests`, `scenarios` and `browser tests`. Without it a red run stays red, names no change and is one incident with the range of changes since the last green commit. `factory land` and `make merge-guard` judge the default branch of such a repo by the batch workflow in place of the CI workflow. A repo whose tests all run in the quick check needs no batch (full check under 5 minutes: no batch). The server pushes the newest commit whose full run passed (a run judged `flaky` included) to the branch `green`, by git from its own checkout and never forced, so `green` only moves forward along the default branch. No workflow of the repo may start on a push to it, and a GitHub ruleset should forbid deleting it and force pushes.
- **`shipping`**: Every project that is no work repo has a way per axis, derived from the file and the last seven days; `factory read landing` and the project page's Setup view say it. Tests: `together` with a `batch`; else `each` while CI takes at most 5 minutes a landed change and the median of its full (else fast) check is at most 5 minutes. Releases, counted over the same seven days as `releases` of `factory read landing`: `together` with a `deploy.cadence`; with `deploy.mode: none`, `none` where no release left and else, as the repo's own workflow releases it, `each` while at most 20 releases left; else `each` while at most 20 changes shipped, and where releases were recorded and are under four fifths of the changes, the limit of 20 judges the releases and the sentence sets them beside the changes. A lead's own `make deploy` of another repo is not recorded. Under five changes in seven days the tests are `each`: too few to judge. Over a limit the project says why in `shipping.noBatch` or `shipping.noCadence` (one line, at most 200 characters, refused beside what it explains the lack of); without the sentence the answer is `open`. A small project writes nothing.
- **`deploy.cadence`**: With it the factory deploys the project itself, and no lead does. It needs `deploy.mode: make` and a `make version`, and `make verify` decides whether a release stands. Give the Makefile a `rollback`, or a red release stays live and stops the timer. With `batch`, only a commit all tests passed on leaves: the factory keeps the branch `green` at that commit, and the project's `make deploy` must then deploy `origin/green`, not the default branch (`scripts/release-ref.sh` is this repo's way). A migration that takes away what the running version still reads says `-- contract: <file of its expand>` in its first line: a release that holds both is refused. `factory deploy now <repo>` releases at once. What leaves when, and what a red release does: `docs/loops.md`, `release`.
- **The brief** (`domains/leads/brief.ts`) gets a `## Checks in this repo` section for such a project: run `fast`
  where the standing orders name the fast gate (step 5 of Land); with `ci: true` leave the full gate to CI (`merge-guard` still demands
  its green run on the exact head); rerun one heavy suite only to reproduce a CI failure. A
  project without `checks:` gets no section: its brief names no gate, and `factory land` runs `make check` where no CI proves the head. With or without them, the test-slot hook puts a
  lead's own test runs and whole-project typechecks under `factory slot run` (its `--help` says how to name it).
- **A gate needs a pull request.** With `ci: true` and no `via: pr` ship rule, CI runs after the push and gates
  nothing: `factory project check` warns (never refuses, and the hygiene pass files nothing for it), and the project's
  page and `factory project show` say "CI after the push, no gate". A red result is filed by the watch above.
- **A lock script sees the landing.** `factory land` sets `FACTORY_LANDING` (`window` or `line`) on the check it runs itself, while it holds the merge window or proves its head in line; a repo's lock script may let that run go first. A check a lead starts by hand has no value.
- **Slots.** The slot name is the step (`software-factory check-fast` beside `software-factory unit`), so the ledger
  learns the fast tier's peak apart from the whole gate's.
- **Test results.** `factory slot run` sets `FACTORY_JUNIT_DIR` (a fresh directory) for the command and posts the `*.xml` JUnit
  files left there beside the step's cost: that is how the flaky tests and the failed-run minutes per project are measured
  (`factory read throughput`, `tests`). `factory read test-failures --repo <project>` names the failed and flaky tests of its red runs for 14 days, and under `ci` the tests red in CI with their branches. A repo's check targets write JUnit only when the variable is set, one file per
  runner, so CI and a bare local run write none:

  | Runner | What writes the file | Retries in it |
  |-|-|-|
  | Bun | `bun test --reporter=junit --reporter-outfile=$FACTORY_JUNIT_DIR/<name>.xml` | none up to 1.4.5 (the final attempt only); a later release writes them |
  | Playwright | reporter `['junit', { outputFile, includeRetries: true }]`, `outputFile` built from `process.env.FACTORY_JUNIT_DIR` | yes, only with `includeRetries` |
  | cargo-nextest | `[profile.ci.junit]` `path = "junit.xml"`; `cargo nextest run --profile ci`, then copy `target/nextest/ci/junit.xml` into the directory | yes |
  | pytest | `pytest --junit-xml=$FACTORY_JUNIT_DIR/<name>.xml` | none |
  | Swift | `swift test --parallel --xunit-output $FACTORY_JUNIT_DIR/<name>.xml` | none |
  | Vitest | its `junit` reporter | none |

  A test is its file, suite and name. One that passed on a retry within a run is stored as `flaky` and counts as flake, not as
  a pass; without retry elements a flake shows only as a pass and a fail at one commit.
  Make expands the variable before the slot starts, so put the flags on a target that runs inside a slot, or run it as
  `factory slot run -- make <target>`. Another project's Makefile is its own repo's to adopt.
- **Budgets.** `budgets: { fast: 90s, peak: 2GiB, fail: 10% }` (each key optional) bounds what a project's checks may cost: `fast` the median of a day's steps whose name ends in the last word of `checks.quick` where it states one (a breach is then a `quick_slow` signal, judged from 5 runs a day, and a project with a `batch:` block and no `fast` gets 5m), else of `checks.fast` (its target or script, of a `&&` chain only the last step's; an unnamed `factory slot run -- npm run <script>` records that word) (`<repo> check-changed` or `make check-changed` for `make check-changed`; without `checks:`, its `make check` runs: the check its leads run; seven days of recorded steps with none of those runs is a signal that nothing is measured, so a Makefile that slots only inner steps also slots the whole gate), `peak` the largest peak memory of one step (any slot name, declared under `steps:` or not; one that is no check counts once two sessions ran it within a week; a step the factory mutes, `MUTED_STEPS` in `throughput-loop.ts`, never counts), `fail` the share of a day's steps that exited non-zero (steps of a lead branch before its merge left out; over on two days in a row). A breach is a signal on the project's repo the day it happens and again only after the figure was back inside (`docs/architecture.md`, `selfwatch`; `docs/throughput-loop.md`); `peak` is also the target of the throughput loop's memory finding. `documents: { docs/architecture.md: 60KiB }` (`KiB` or `MiB`) names documents with a byte budget: the weekly and daily hygiene passes' `context` probe files a file over its size, or a path git does not track, with the AGENTS.md budgets' finding. It refuses no change.
- `factory project show` prints `checks` (`null` for none). Another project's `checks:` is its own repo's to adopt: the
  Makefile target and the CI workflow it names are that repo's.

## Key reference

Type `duration` is `30s`, `30m`, `2h` or `1d`; `size` is `512MiB` or `18GiB`; `share` is `10%`. A path with `[]` is a
list's entry, `<name>` a map's key.

The setup read says how each key is edited, for a Console form to take: the kind and the choices from the schema, the
label, group, unit and choice names from `packages/contract/src/project-form.ts`. Give a new key its words there; one
without shows its own name, and `make check` names it in a notice.

<!-- keys:start (generated by scripts/project-schema.ts; edit the schema, then `bun scripts/project-schema.ts`) -->

| Key | Type | Default | What it means |
|-|-|-|-|
| `apiVersion` | `factory/v2` | required | the file format; `factory/v2`, any other is a broken file |
| `name` | string | required | the repo's directory name; in a lead's clone `project check` and `land` read the one its `hub/<name>.git` origin names; any other name is refused |
| `host` | string | — | the host the repo's alerts sit on, a key of config/infra.json's hosts (`macmini`, which `mini` also names), so its Kuma and HyperDX alerts join that host's incident; it wins over the hosts of `deploy.targets` |
| `deploy` | object | `{}` | how a shipped change is deployed and watched |
| `deploy.mode` | `auto`, `make`, `agentic`, `none` | `"none"` | how a shipped change reaches production. `auto`: a push to the default branch deploys (CI, Vercel, RollHook), the Watch asks no `make version`; `make`: the lead runs `make deploy` and `make version` reads the live sha; `agentic`: the lead deploys by its own steps; `none`: nothing deploys, done is merged with CI green |
| `deploy.targets` | list of object | `[]` | where a deploy is verified, one entry per place. Empty: the Watch runs `make verify` when the Makefile has it. Listing `make <target>` alone runs that target instead: the way for a repo whose `verify` also reads state it does not own (another target's deploy gate) to be judged on its own |
| `deploy.targets[].name` | string | required | the target's name, shown on the project page (`mini`, `prod`) |
| `deploy.targets[].host` | string | — | the machine the target runs on (`mini`, `vps`, `homelab`). Where the project states no `host:` and its targets name one host of config/infra.json (`mini` is `macmini`), its Kuma and HyperDX alerts join that host's incident. `mini` makes the weekly hygiene pass judge the repo against the run rules for the mini (`runrules`), which it otherwise does only for a repo with a root `mini-services.yaml` |
| `deploy.targets[].verify` | string | required | how a deploy is proved: `make verify` (or another `make <target>`) run in the repo, or an http(s) URL the Watch GETs and expects 200 from |
| `deploy.hold` | duration | `"0m"` | how long a shipped change is watched before it counts as done (`30m`, `2h`, `1d`, at most 7d). Give an asynchronous deploy (CI, a rolling swap) its time here |
| `deploy.paths` | list of string | `[]` | globs of the paths a deploy carries (`apps/**`, `Makefile`). Empty: every path that is not inert deploys. Set: a ship touching none of them records no deploy and no deployed-version check, as a rewrite built beside the running system must |
| `deploy.cadence` | duration | — | how often a release leaves (`2h`), with `mode: make` and a `make version` only. Set: the factory runs `make deploy` itself once this time is over and the newest green commit moved, a lead lands and ships without deploying, and an incident, a security fix, a change taken back or `factory deploy now <repo>` leaves at once. Unset: every lead deploys its own change |
| `deploy.public` | object | — | the ref the users' version is built from: `{branch: <name>}` or `{tag: <glob>}` (the newest matching tag by version). Set it only when that is not the default branch; unset, a change counts as live once a ship was seen live |
| `deploy.public.branch` | string | required | the branch of origin the public version is built from |
| `deploy.public.tag` | string | required | a glob of release tags (`v*`); the newest match by version is the public one |
| `deploy.probes` | list of object | `[]` | HTTP probes the Watch runs after every deploy, beside the targets |
| `deploy.probes[].name` | string | required | the probe's name in the Watch's evidence |
| `deploy.probes[].http` | string | required | the URL the Watch GETs |
| `deploy.probes[].expect` | integer 100–599 | `200` | the HTTP status the probe expects |
| `views` | list of string | — | globs of the files that draw what a user sees (`App/Sources/History*.swift`). A ship that landed one of them takes `--picture <file>` or `--no-picture "<why>"`, else it is refused. Unset: no ship is asked |
| `ship` | list of object | `[{"via":"push"}]` | how a change lands: a list of `{ via }` rules; any `via: pr` makes the Watch expect CI |
| `ship[].via` | `push`, `pr` | required | `pr`: changes land through a pull request, so the Watch expects CI on the head; `push`: straight to the default branch |
| `work` | boolean | `false` | `true`: the repo stays a work repo though it has a project.yaml: the read token never sees its words and it hears the owner and the lead of an Issue only. For a repo of another organisation the factory builds in |
| `merge` | `factory`, `person` | — | who merges a change of this repo: `factory` (the lead lands it, by an admin merge where the forge wants a review) or `person` (a person approves it: `factory land` waits for the approval and holds no merge window). Unset: `person` for a host-local file, `factory` for a committed one |
| `members` | list of object | — | only in a host-local file: the repos cloned under this checkout that the project covers. A member with a project file of its own follows that file instead |
| `members[].path` | string | required | the member's checkout, relative to the project's checkout (`repos/some-service`); it must stay inside it, links followed |
| `members[].merge` | `factory`, `person` | `"person"` | who merges an ordinary change of the member |
| `members[].dependabot` | `factory`, `person` | — | who merges a pull request that app/dependabot opened, by its author on GitHub and never its branch name; unset: as `merge` |
| `accounts` | list of string | — | the Claude accounts (names in the factory's accounts registry, `me2`) that may work in this repo; unset: every account |
| `rules` | list of string | — | where the repo's own rules are, up to 8 files: a path inside the repo (`docs/rules.md`) or an absolute one on the host. The lead's brief points at them |
| `leads` | integer 1–64 | `64` | how many leads may work in the repo at once (one more for a fix while the line is stopped). Unset: 64, no cap beyond the host's memory, load and accounts; a value above 64 is clamped with a warning. A lower cap is an exception the file gives its reason for (NL32) |
| `lanes` | map of integer 1–64 or object | `{}` | resources inside the repo: `{apple: 1}` (or `{apple: {leads: 1}}`) lets one lead of lane apple run at once. A lane a row or Issue names and this does not declare is unlimited within `leads` |
| `lanes.<name>.leads` | integer 1–64 | required | how many leads of the lane run at once |
| `env` | map of string | `{}` | variables exported into every lead's session in this repo (`ORB_FORMAT: json`), at start and when a dormant lead is resumed; values are strings of one line, at most 500 characters, and this file is public: never a secret. A name the factory or the host owns (`FACTORY_*`, `CLAUDE*`, `ANTHROPIC_*`, `USAGE_*`, `PATH`, `HOME`, ...) is refused |
| `slots` | object | `{}` | the repo's test-slot limits |
| `slots.run` | duration | — | how long one `factory slot run` of this repo may hold a test slot before it is stopped, the time its nested slot calls stood in the line left out (at least 1m, at most 6h; unset: 30m) |
| `steps` | map of object | `{}` | the repo's named steps (`unit`, `layout`): the Makefile target, what each needs and where the factory may run it. A step not named has no declared need, so the factory learns it like one that says nothing about `remote`; where the file has `steps.defaults` it takes them, else it takes the `mac` and `browser` needs of the other steps, and with either stays on the mini |
| `steps.defaults` | object | — | what every step takes where it sets none itself; not a step |
| `steps.defaults.image` | string | — | `dockerfile` by its new name: the repo's own image for the step |
| `steps.defaults.platforms` | list of `linux/amd64`, `linux/arm64` | — | the `platforms` of every step that states none |
| `steps.defaults.network` | boolean | — | `true`: the same as `needs: [network]` |
| `steps.defaults.git` | boolean | — | `true`: the same as `needs: [git]` |
| `steps.defaults.bun` | string | — | the `bun` of every step that states none |
| `steps.defaults.where` | `mini` | — | `mini`: no step of the repo leaves the mini, a step the file does not name included, unless it says `remote` or `native: true` itself; needs `why` |
| `steps.defaults.why` | string | — | why the repo stays on the mini, shown where a step was placed; with `where` only |
| `steps.<name>.make` | string | — | the Makefile target that runs the step (`test`); `factory project check` warns when it is missing |
| `steps.<name>.needs` | list of `linux`, `mac`, `browser`, `apple`, `secrets`, `services`, `git`, `network` | `[]` | `linux`, `mac`, `browser`, `apple`, `secrets`, `services`, `git`, `network`: what the step needs of its host. `mac`, `apple`, `secrets` and `services` keep it on the mini (a `mac` step with `native: true` may also run on a MacBook step host) |
| `steps.<name>.remote` | boolean | — | `true`: the factory runs the step on a free Linux step host of its own settings first, even with a mini slot free, and keeps it on the mini only when no host serves it, or it has waited for a full host as long as it runs there (then the step's own runs of the last 7 days decide too: a host more than a fifth slower, or more than 3 times while a queued Issue waits for the mini, over at least 5 runs, does not get it). The repo's word that the step passes on Ubuntu 24.04 in the step image. Unset: the same for a step with none of the needs `mac`, `apple`, `secrets`, `services`, but on trial until it has two green runs off the mini (only to an idle host while the mini makes it wait); `false`: never. The owner still admits the project to a host (`FACTORY_STEP_HOSTS`), and a step red there but green on the mini loses its place on that host for a hold that starts at 1 hour and doubles with each repeat, up to 7 days; an unset step with three such disagreements in a week stays on the mini for 30 days |
| `steps.<name>.minMemory` | size | — | the least memory, RAM plus swap, a step host needs for the step (`8GiB`): a smaller one never takes it, and the step's container ceiling there is never below it. For a step its learned peak undersells: a cold build far heavier than the warm runs, or one that asks for more than it uses (a large `mmap`) |
| `steps.<name>.native` | boolean | — | with `needs: [mac]`: `true` says the step may also run natively on a MacBook step host, off the mini, in a macOS sandbox: it writes only its own copy of the tree, reads nothing else of the home, and reaches the network only with `needs: [network]`. Not with `apple`, `secrets`, `services`, a `dockerfile` or `remote: false`; the owner still admits the project to the host (`FACTORY_STEP_HOSTS`) |
| `steps.<name>.dockerfile` | string | — | the repo's own image for the step off the mini (a Dockerfile in the repo, built on the step host once per content); unset: the factory's (Ubuntu 24.04, git, jq, make, shellcheck, Node, bun and the PostgreSQL server binaries). Required for `needs: [browser]` off the mini. A warm box needs `bun` on its `PATH`; without it the step says so and runs in a container of its own (an install stays on the mini) |
| `steps.<name>.platforms` | list of `linux/amd64`, `linux/arm64` | — | the docker platforms the step's image builds and runs for; unset: both with the factory's image, `linux/amd64` alone with a `dockerfile`. A step host runs the step as the first platform of its own list that is named here, and the step stays off a host with none |
| `steps.<name>.sparePlatforms` | list of `linux/amd64`, `linux/arm64` | — | platforms of the step that are a second choice: a step host running it as one of them takes it only when no other host has room, and either a step host serves it while the mini gives it no place or the mini makes the run wait and the wait plus its run there is longer than the run on that host. For an architecture the step is much slower on. A pin and `--off-mini` still reach it |
| `steps.<name>.bun` | string | — | the bun of the step image; unset: the version of the repo's `packageManager` (`bun@1.4.3` in package.json) |
| `steps.<name>.carry` | list of string | `[]` | git-ignored paths the step reads (build output such as `packages/x/dist`): they travel with the tracked and untracked files |
| `steps.<name>.split` | integer 2–8 | — | how many parts the step may run in at once: `factory slot run` takes one place as usual and up to this many while they are free, and runs the command once per place with `FACTORY_STEP_SHARD=i/N`, which the repo's runner divides its files by (Playwright, Vitest and `bun test` take it as `--shard`; in a Makefile `$(if $(FACTORY_STEP_SHARD),--shard=$(FACTORY_STEP_SHARD))`). With one place free it runs whole, without the variable. Not for a step with `returns` or `needs: [apple]` |
| `steps.<name>.vars` | list of string | — | names of variables the step reads: one set in the caller's environment reaches the step on a step host, as a make command-line assignment (any other command gets it in its environment). No other variable of the caller travels |
| `steps.<name>.returns` | list of string | — | files or directories the step writes that the caller reads: they travel to the step host and are copied back after the run. A directory is mirrored, deletions included, only after exit 0; a file the worktree changed meanwhile is kept |
| `steps.<name>.image` | string | — | `dockerfile` by its new name: the repo's own image for the step |
| `steps.<name>.network` | boolean | — | `true`: the same as `needs: [network]` |
| `steps.<name>.git` | boolean | — | `true`: the same as `needs: [git]` |
| `steps.<name>.writes` | list of string | — | `returns` by its new name: the files or directories the step writes back |
| `steps.<name>.where` | `mini` | — | `mini`: the step never leaves the mini, in place of `remote: false` and the needs `mac`, `apple`, `secrets`, `services`; needs `why`. Unset: the step may leave |
| `steps.<name>.why` | string | — | why the step stays on the mini; with `where` only |
| `budgets` | object | `{}` | what the repo's checks may cost; a day over one is a signal on the repo. A key left out is no budget |
| `budgets.fast` | duration | — | the most the median of a day's runs of the `checks.quick` target, else of `checks.fast`, may take (`5m`; with `checks.quick` and a `batch:` block, 5m unwritten); without `checks:`, of its `make check` runs; runs on a maintenance branch are not counted |
| `budgets.peak` | size | — | the most peak memory one check step may take (`4GiB`); steps on a maintenance branch are not counted, and a step that is no check counts once two sessions ran it within a week (a step the factory mutes, `MUTED_STEPS` in `throughput-loop.ts`, never counts) |
| `budgets.fail` | share | — | the most of a day's check steps that may exit non-zero (`30%`); a lead branch's steps before its merge and a maintenance branch's steps are not counted, and a breach needs the share on two days in a row |
| `budgets.documents` | map of string | — | byte budgets of named documents, a tracked path to a size (`docs/architecture.md: 60KiB`); a file over its size, or a path git does not track, is a hygiene finding of the `context` probe |
| `checks` | object or null | `null` | check tiers: a fast local check and the full gate (CI's when `ci` is true). Unset: the lead runs `make check` |
| `checks.fast` | string | required | what a lead runs locally before each push (`make check-fast`, `npm run typecheck && npm test`) |
| `checks.quick` | string | — | what a lead runs before it takes the line in push mode (`make quick`); its run is the step `<project> quick`, which `budgets.fast` judges as a quick run and a `quick_slow` signal files |
| `checks.full` | string | `"make check"` | the complete gate; `factory land` runs it where no CI proves the head |
| `checks.ci` | boolean | `false` | `true`: CI runs `full` on the pull request head (a push repo: on the pushed head), so the lead runs only `fast` and relies on that run (`make merge-guard` still demands it green; a push repo's `factory land` checks a rebased head with `fast`) |
| `checks.ownSlots` | boolean | — | `true`: `fast` and `full` take their own test slots inside, so a lead's `factory slot run` around either one takes none and each inner step is queued and placed on its own. Leave it out where a check has no inner slot step: its load would go uncounted. No whole run is recorded, so a `budgets.fast` needs an inner step named with the check's last word |
| `checks.offMini` | list of string or object | — | the steps that together are the full gate off the mini. Each entry names a step of `steps` with `remote: true`, or is `{ step, jobs }` with the names of the CI jobs that hold the same tests. Where those jobs wait for a hosted runner, `factory land` runs the step on the step hosts; a step is proven by green jobs or a green run there, and the head lands once all are. An entry with no job starts when any job waits. Unset: the land waits for CI |
| `checks.offMini[].step` | string | required | the step name, its variables after it, as in the short form |
| `checks.offMini[].jobs` | list of string | required | the names of the CI jobs that hold the same tests as the step |
| `ciWorkflow` | string | `"ci.yml"` | the file name of the repo's CI workflow (`ci.yml`, `build.yml`; `ci.yml` in a repo that holds no such file and one other workflow means that workflow): the run of it on the head is the CI `factory land` waits for and `make merge-guard` (`MERGE_GUARD_WORKFLOW`) judges |
| `batch` | object | — | when all tests run on the default branch: the batch workflow is started on its newest commit. Unset: never |
| `batch.changes` | integer 1–100 | `10` | so many landed changes since the last tested commit start a run |
| `batch.after` | duration | `"60m"` | the oldest untested change waits at most this long for a run |
| `batch.workflow` | string | `"full.yml"` | the workflow that runs the batch: started with the input `sha`, its run named `CI full run of <sha>` |
| `batch.inputs` | map of string | `{}` | inputs the workflow is started with besides `sha` |
| `batch.paths` | list of string | `[]` | globs of the files the batch tests (`*` within a folder, `**` across folders): a change that touches none counts as tested without a run. Empty: every file |
| `shipping` | object | — | why a project over a limit keeps testing or releasing change by change. Both ways are derived from the file and the last seven days; write a sentence only where `factory read landing` says one is missing. Unset: none |
| `shipping.noBatch` | string | — | why all tests do not run in batches although the limit is passed; refused beside `batch` |
| `shipping.noCadence` | string | — | why releases do not leave on a timer although the limit is passed; refused beside `deploy.cadence` |
| `doctor` | string or null | `null` | `make doctor`: a read-only command of seconds that exits 0 when this host can run the project, else non-zero with one line per missing prerequisite and its fix. Red keeps every lead of the repo from being admitted (but the lead of the Issue self-watch files to fix it) and the hygiene `check` probe from running |
| `hygiene` | object | `{"check":true,"pages":[],"holds":[],"waive":[],"skip":[],"only":[],"probes":[]}` | what the weekly hygiene pass runs on the repo |
| `hygiene.check` | boolean | `true` | `false`: the repo's `make check` needs a lab the factory host does not have, so the weekly pass skips its `check` probe (with `reason`) |
| `hygiene.reason` | string | — | why `check` is false, or why `idleAfterDays` or `deps` depart from the defaults; required then |
| `hygiene.idleAfterDays` | integer 0–3650 | — | days without a commit on the default branch after which the repo is idle: its `deps` refresh and document judgment run monthly instead of weekly (default 30); 0 is never idle; needs `reason` |
| `hygiene.deps` | object | — | the bar the `deps` refresh must clear before it is filed; a key left out keeps its default |
| `hygiene.deps.runtimeStaleDays` | integer 1–365 | — | a runtime dependency a minor or more behind whose latest version is at least this many days old files the `deps` refresh (default 30); needs `reason` |
| `hygiene.deps.behindRows` | integer 1–1000 | — | this many dependencies behind in all (after their cooldown, patches and dev tools included) file the `deps` refresh (default 10); needs `reason` |
| `hygiene.readme` | `sells` | — | the repo sells: the `readme` probe also refuses a README with no picture before its first command (absent: no picture is asked for) |
| `hygiene.pages` | list of object | `[]` | pages beyond the Markdown documents that make claims about code, at most 8; a file two globs match takes the first |
| `hygiene.pages[].glob` | string | required | tracked files (a glob from the repo root) the weekly document judgment reads with the Markdown ones; every `llms.txt` and `llms-full.txt` is read without a declaration |
| `hygiene.pages[].against` | string | — | the project whose product these files make claims about: they are judged against that project's code at its default branch; never a work project |
| `hygiene.holds` | list of object | `[]` | dependency versions the repo cannot take, each with its reason: held rows never count toward the `deps` bar and the scripted fix leaves them. A high advisory with a fixed version still files. An installed package's exact peer dependency holds without an entry |
| `hygiene.holds[].name` | string | required | the dependency as the refresh names it: a package, a crate, an image, `owner/repo` of an action, `bun` or `node` for a runtime |
| `hygiene.holds[].version` | string | required | the version line not taken: `"4"` holds every 4.x and lapses when 5 is the newest. While the newest version is on the line, an older newer one is not offered either |
| `hygiene.holds[].reason` | string | required | why: the plan and the Setup view show it |
| `hygiene.holds[].ecosystem` | `npm`, `cargo`, `python`, `swift`, `docker`, `actions`, `runtime` | `"npm"` | whose dependency it is (npm, cargo, python, swift, docker, actions, runtime; default npm) |
| `hygiene.waive` | list of object | `[]` | single findings the repo keeps as they are, each with its reason, at most 50: the pass neither files nor reopens that key, and no scripted fix touches it; removing the line or passing its `until` lifts it |
| `hygiene.waive[].key` | string | required | the finding's exact key, as the Issue and the project page show it (`links:docs/a.md`, `probe:<name>`, `judgment:<kind>:<path>`) |
| `hygiene.waive[].reason` | string | required | why this one stays |
| `hygiene.waive[].until` | string | — | the last day the waiver holds: from the next day on the finding is filed again. Unset: it holds until removed |
| `hygiene.skip` | list of object | `[]` | built-in probes the repo opts out of, each with its reason (advisories, links, retired, project, deps, ci, agentsmd, readme, need, offers, stale, deadcode, runrules, browser, context) |
| `hygiene.skip[].probe` | `advisories`, `links`, `retired`, `project`, `deps`, `ci`, `agentsmd`, `readme`, `need`, `offers`, `stale`, `deadcode`, `runrules`, `browser`, `context` | required | the built-in probe switched off |
| `hygiene.skip[].reason` | string | required | why: a probe is never switched off without one; the pass shows it |
| `hygiene.only` | list of `dependabot` | `[]` | the repo is swept for these opt-in probes (dependabot) and nothing else: no `make check`, no document judgment, none of its documents read. It is also the one way a work or host-local project is swept at all (NL78); without it those stay skipped |
| `hygiene.probes` | list of object | `[]` | the repo's own weekly probes, at most 16 |
| `hygiene.probes[].name` | string | required | the probe's name; a finding is keyed `probe:<name>` |
| `hygiene.probes[].target` | string | required | the Makefile target the loop runs as `make <target>` in a throwaway checkout; any exit but 0 is a finding |
| `signals` | object | `{}` | which automatic sources the repo listens to; a work repo lists none and hears the owner only |
| `signals.github` | object | — | which of the repo's GitHub issues come in as signals, and `checks: false` |
| `signals.github.label` | string | `"factory"` | a GitHub issue with this label is filed as a signal, whoever opened it |
| `signals.github.checks` | boolean | `true` | a red check on the default branch's head is filed as an incident, healed when green; watched for every project but a work one, with or without this block, until `false` |
| `signals.github.author` | string | — | every new issue this login opens is filed without the label; set together with `since` |
| `signals.github.since` | string | — | issues of `author` opened before this are never filed; set together with `author` |
| `signals.launchd` | list of string | — | LaunchAgent labels on the mini whose crash or failed exit is filed as a signal on this repo |
| `plan` | object | `{"filing":"ready"}` | how the rows of the plan folder (`docs/plan/`) become Issues |
| `plan.filing` | `ready`, `merge` | `"ready"` | `ready`: a folder row is filed when every row it waits for is done and its time has come. `merge`: every open folder row is filed on the first planning pass after its file lands, in dependency order, its `after`, `needs`, `follows` and `supersedes` written as the Issue's edges and its `gates` as its gates; a wait on a row not filed yet holds the Issue until that row files. Rows of `docs/plan.yaml` file as `ready` either way. Switching back files the rest the old way and no row twice |
| `about` | object | — | the public record of the project: its name, descriptions, state, links, packages, topics and facts, in one place. Unset: the project has none. A work repo cannot have one |
| `about.title` | string | required | the display name, at most 40 characters |
| `about.line` | string | required | the short description: one line of at most 100 characters that ends in a full stop and starts with what the project is |
| `about.text` | string | required | the long description: one line of at most 240 characters that ends in a full stop |
| `about.state` | `live`, `beta`, `building`, `personal` | required | how far it is. `live`: in use and supported; `beta`: usable, may still break; `building`: not released; `personal`: built for its owner, public to read |
| `about.group` | `product`, `stack` | required | the group it is shown in: `product` for people to use, `stack` for what products are built with |
| `about.parent` | string | — | the project it is shown under, by its `name`; never itself |
| `about.site` | string | — | the project's own site |
| `about.docs` | string | — | its documentation, when that has an address of its own |
| `about.packages` | list of object | — | the packages it publishes, the main one first |
| `about.packages[].registry` | `npm`, `ghcr`, `brew` | required | where the package is published |
| `about.packages[].name` | string | required | its full name there (`basalt-ui`, `ghcr.io/<owner>/<image>`, `<owner>/tap/<formula>` for Homebrew). The README badge depends on registry and name: npm shows the npm version, ghcr and tap brew names (with a slash) the latest GitHub release, other brew names the Homebrew formula version |
| `about.topics` | list of string | required | up to 8 different topics for GitHub and the package keywords: lowercase letters, digits and hyphens, at most 50 characters each |
| `about.uses` | list of string | required | the sibling projects it is built with, by their `name`; `[]` for none, never itself |
| `about.facts` | list of string | required | three to five facts a visitor can check, each one line of at most 110 characters |
| `about.figures` | list of object | — | up to 3 live numbers, each read from a JSON answer |
| `about.figures[].label` | string | required | what the number counts (`users`) |
| `about.figures[].url` | string | required | the address that answers with JSON |
| `about.figures[].path` | string | required | where the number sits in the answer: keys or list indexes joined by dots (`data.0.count`) |
| `about.figures[].floor` | integer from 1 | required | the number is rounded down to a multiple of this (`1000`) |
| `about.credit` | string | — | the file of the project's site whose footer names each project of `uses` |
| `about.private` | boolean | `false` | `true`: the GitHub repo is private, so nothing links to it |
| `about.show` | boolean | `false` | `true`: the project is in the public list |
| `heal` | list of object | `[]` | alerts that wait for their own recovery before they are filed |
| `heal[].when` | string | required | `<source>.down`: the alert this rule settles |
| `heal[].grace` | duration | required | how long the `down` waits for its `up` before it is filed (at most 1d) |
| `heal[].runbook` | `make restart` | — | run first, before the grace starts |
| `heal[].max` | integer 1–5 | `1` | how many heals in a row before it is filed anyway |

Retired keys: accepted and dropped so an older file still parses, read by nothing; `factory project check` warns on each.

| Key | Type | Default | What it means |
|-|-|-|-|
| `deploy.migrations` | list of string | — | Retired: read by nothing; no gate or brief ever used it. Where migrations live and how they run belongs in the repo's AGENTS.md. Remove it. |
| `ship[].paths` | list of string | — | Retired: read by nothing; no code ever matched a change against these globs. The factory reads only whether any rule ships `via: pr`. Remove it. |
| `lanes.<name>.memory` | any | — | Retired: no admission reserves memory for a lane. Accepted and dropped. Remove it. |
| `policy` | any | — | Retired: a Decision takes its default or reaches the owner, with no policy. Accepted and dropped. Remove it. |
| `jobs` | any | — | Retired with the old core; accepted and dropped. Remove it. |
| `ticktick` | any | — | Retired with the old core; accepted and dropped. Remove it. |

<!-- keys:end -->
