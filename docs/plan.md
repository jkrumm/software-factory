# The plan file

A project's `docs/plan.yaml` is its plan: the work not yet filed, as rows. The server reads it from the repo's default
branch, files each row as an Issue when the row may start, and tracks the row until that Issue closes. This page is the
one description of the format. The schema is `PlanFile` in `packages/contract/src/plan-file.ts`; the example below
is parsed against it by `apps/server/test/planning/plan.test.ts`, so it cannot drift.

## The file

```yaml
version: 1
rows:
  - key: intake
    issue: 149
  - key: export-paging
    title: Page the account export
    facts:
      why: |-
        The export button times out on large accounts, so support exports them by hand.
      what: |-
        src/export/stream.ts and its test; nothing in the UI.
      change: |-
        Write the export in pages of 500 rows in src/export/stream.ts instead of one query.
      acceptance: |-
        Exporting a 100k-row fixture in test/export.test.ts finishes in under 5 s and `make check` passes.
      decided: |-
        Pages of 500 rows, no background job: the filer's.
      not: |-
        The import path: row import-paging does it.
  - key: export-docs
    kind: docs
    title: Document the paged export
    lane: docs
    after: [export-paging, intake]
    after_needs: shipped
    after_days: 7
    not_before: 2026-12-01
    facts:
      why: |-
        Support still describes the one-query export.
      what: |-
        docs/export.md only.
      change: |-
        Describe the paged export and its 500-row page.
      acceptance: |-
        docs/export.md names the page size and make check passes.
  - key: console-seed
    repo: software-factory
    after: [other-project:schema-change]
    title: Seed the Console fixtures
    facts:
      why: |-
        The Console needs the new schema in its fixtures.
      what: |-
        apps/console/fixtures only.
      change: |-
        Regenerate the fixtures from the new schema.
      acceptance: |-
        The Console tests pass on the regenerated fixtures.
```

A one-line fact that contains `: ` (a colon and a space) is not a string to YAML but a nested mapping, and the file does not
parse: quote it or write it as a block scalar, as the example does (`why: |-` and the text indented below; `|-` keeps no
trailing newline).

`version` is `1`. `rows` is a list, empty (`rows: []`) once every row is done and pruned. Unknown keys anywhere are refused: the file is strict. A file over 1 MiB, or with more than 100 YAML aliases, is
a broken plan.

## A row

| Key | Meaning |
|-|-|
| `key` | The row's name, unique in the file and never used before in this project's plan (see Pruning): lowercase letters, digits and dashes (`docs-sweep`). Other rows name it in `after` |
| `title` | The filed Issue's title, up to 200 characters. Required unless the row adopts an Issue |
| `name` | The short name pages show: at most 60 characters, a thing or an effect; good: "Mail settings save on the phone", bad: "fix(mail): apps/web/settings.tsx, three bugs". Missing: made from the title |
| `facts` | What the filed Issue's lead reads, an object of the same shape as `factory issue schema` prints: `why`, `what` (exact paths), `change`, `acceptance`, `decided` (each settled choice, a line each, with whose it is: the owner's words and their date, or the filer's), `not` (what is out of scope, and which Issue or row does it), and any other key you add. No key is required; `factory plan check` warns when `what` names no path, `acceptance` is missing, `why` is missing or blank, the facts name more than about ten files (split the row) or the facts hold more than 3,000 characters (cut them to the outcome and the check). Required unless the row adopts an Issue |
| `kind` | `feature` (the default), `bug`, `chore`, `docs` or `incident` |
| `seat` | The tier and effort the Issue's lead starts on. Default: no seat (the light rule, else the role table's `lead` row); in doubt `{role: lead, moveUp: true}`; a seat above the lead row starts there only with a `why`. See Choosing the seat |
| `lane` | A resource inside the repo (`apple`): lowercase letters, digits, dashes. The target project's `project.yaml` `lanes:` caps how many leads of a lane run at once. See `docs/project.md` "Lanes" |
| `prio` | The queue priority its Issue is filed with, an integer from -1000 to 1000 (default 0): among the queued Issues of one effective plan rank (docs/architecture.md "Queue order") higher runs first. It is `factory issue prio` applied at filing (recorded once, actor `plan`), so rows that become filable together run by `prio`, then file order; a later `factory issue prio` on the Issue overrides it. Not allowed on an adopted row (`issue`) |
| `checkpoint` | `gate` is the one checkpoint: an owner gate, the one way a filer makes the owner read. The row's lead owes a one-page Spec, its ship is refused until one is submitted, and only the owner's own verdict ends the wait (no default after 24 hours, no settle by rule), so rows `after` it wait for him. |
| `repo` | The project the Issue is filed in; default: the project whose plan this is. A row may target another repo |
| `after` | Rows that must be done first, in this file (`export-paging`) or another project's plan (`other-project:schema-change`). At most 20 per row (the most `issue new --after` accepts); a plan with more is broken. Drop edges already implied through other rows (a transitive reduction): if `c` waits for `b` and `b` for `a`, `c` needs no `after: [a]` |
| `after_needs` | `closed` (the default: an `after` row releases the row when its Issue closes in any outcome) or `shipped`: every `after` row must have closed `done` or `healed`, or `cancelled` as shipped elsewhere (`factory issue cancel <id> --shipped-elsewhere --reason "..."`: the owner released the work outside the factory, the reason says where; the Issue's outcome stays `cancelled`). An `after` row that closed `dropped` or plain `cancelled` then **holds** the row: it stays `waiting` with the reason `held: <row> (<Issue> closed <outcome>); …` until a person or a planning session settles it; `factory plan show` names it. Needs `after`; one value for all the row's `after` rows. For a chain whose next row needs what the previous one shipped |
| `not_before` | A date (`2026-12-01`, midnight UTC) or a datetime (`2026-12-01T09:00:00Z`; with no offset it is UTC). The row is not filed before then. `factory issue new --not-before` takes the same format: that Issue is filed at once, stays queued (queue reason `date`) and no lead starts before then. A lead's dated follow-up is a row: its own `issue defer --until` is taken as 24 hours at most, 30 days with `--dated` and a `--reason`, which is for an Issue already filed |
| `after_days` | Whole days, 1 to 365; needs `after`. The row also waits until that many days after the **latest close** among its `after` rows (any outcome, like `after`), so "delete v1 a week after the cutover" needs no date written in advance. The wait reason names the close and the end of the window; it combines with `not_before` (both must be past) |
| `issue` | Adopts an Issue you filed by hand: its number (`149`). See below |
| `checkpoint: spec` | Retired. Read so an old file parses, flagged as a warning (delete the key, or write `gate`), never evaluated. A row file of a plan folder takes `gate` only |
| `stable_days` | Retired. Read so an old file parses, flagged as a warning, never evaluated. Do not write it |

## The plan folder

A plan may also be written as a folder, one file per row:

```text
docs/plan/<plan>/plan.md              the plan: frontmatter and free text
docs/plan/<plan>/<key>.yaml           one open row
docs/plan/<plan>/done/<key>.yaml      one done row
```

Both layouts are valid until `docs/plan.yaml` is removed. `factory plan check` reads both, and the server files rows from
both. It stores the folder's plans and rows at each sync: a file
that does not parse marks its own row (the last good copy stays), and a key that is in both layouts is a plan error, so the
last valid `docs/plan.yaml` stays in force. A default branch that holds neither a file below `docs/plan/` nor
`docs/plan.yaml`, in a repo whose folder the store holds, is a read failure: the sync keeps what it has and says so (a
deliberate removal commits an empty `docs/plan.yaml`). The schemas are in `packages/contract/src/plan-folder.ts`;
unknown fields are refused, and a file is at most 64 KiB.

`plan.md` starts with a frontmatter between two `---` lines: `product`, `title`, and optionally `name` (one to three
words, at most 40 characters), `about` (the projects the plan builds, 1 to 10), `outcome` (at most 200 characters),
`not_looked_at` (what the plan did not look at, at most 500 characters; shown with its steps), `concept` (where the concept lives), `appetite` (`{usd, days}`), `decided` (a list of `{date, words}`), `chunks`,
`release` ("A plan released together") and `later` ("A later plan"). A plan with an open row file writes all of `name`, `about` and `outcome`, or none. The body is
free text.

### A plan released together

`release: together` in `plan.md` has a plan tested in full once and released once, after its last row. Without the key nothing changes. It counts in each repo its rows build that has `batch` or `deploy.cadence`, and for basalt-ui's release Issue, which has neither; its changes still land on the default branch one by one. A repo that deploys on every push (`deploy.mode: auto`) still does: there the key holds the full run alone.

- While the plan has rows to land there, its landed changes start no full run by their number or age, and the release timer and basalt-ui's release Issue wait. Once the last row has landed the run starts at once, and when it is green one release leaves.
- A row that has landed opens its dependents in the same plan, `after` and `needs` alike: its Issue closes only after the one run. Rows of other plans still wait for the close. A row that only measures does not hold the run.
- An incident, a security fix, a change taken back, a repair of a red check and `factory deploy now` do not wait. They take along what has landed. In a repo with a batch and no cadence such a change keeps the repo's own rule.
- A change of another plan keeps the repo's own rule, and its run tests everything landed.
- The wait ends by itself 24 hours after the oldest untested change, or when the plan is paused, closed or made later. The repo's own rules then apply until the plan goes on.

`factory plan show` says what such a plan waits for in its first line: "9 of 12 landed; all tests and one release after the last".

`chunks` names the chunks of a plan. A row's chunk is the second segment of its key (`ag-eff-spike` is in chunk `eff`); `chunks` maps a readable name to the segments it holds, for example `Launch: [v1, cutover, release]`, and a segment no entry names is its own chunk, named by the segment. A segment in two chunks, or a name with no segment, is a `factory plan check` error. The server stores the map with the plan and serves it in `plan show` (`chunks`, by plan folder) and `read plan-graph`; `read plan-roadmap` counts each chunk's rows done of total (no screen draws it yet). A plan's `title` is stored too and named in that read.

The key of a row is its file name, never a field. A key is used once: across open and done files, every plan of the folder
and `docs/plan.yaml`. A row file holds `title` and `facts` (both required) and optionally `name`, `kind`, `group`, `seat`, `repo`,
`lane`, `prio`, `checkpoint`, `paths` (the parts of the repo the row owns), `after`, `needs`, `gates`, `follows`,
`supersedes`, `template` and `measures` (at most 200 characters: the row is a dated measurement, not a build). Fields it
shares with a row of the file mean the same.

| Field | The row waits for |
|-|-|
| `after` | Rows or Issues (`'#5156'`) that close first, in any outcome |
| `needs` | What must have shipped (closed `done` or `healed`): a row (`export-paging`, `other-project:schema-change`), an Issue (`'#5156'`), or `{row, days}`: shipped, then `days` whole days after its close. `closed: true` beside `days` releases it on any close |
| `gates` | Something outside the plan: `{date}`, `{release}`, `{owner, answers, default, by}` (below) or `{pr}` |

`after` and `needs` together are at most 20 entries on an open row.

An owner gate is the card the owner answers, so `factory plan check` refuses one that he could not act on: `owner` is the
question itself (a question mark, never a title or a pointer at a conversation), `answers` names at least two answers with
what each does, `default` is one of them and `by` is the date the factory takes it. `plan graph` and `plan split` refuse
it too. The lead reads the answer with what it does in a note.

```yaml
gates:
  - owner: Should standard reviews run on the cheap seat for a week?
    answers:
      - answer: run the trial
        does: standard reviews run on the cheap seat, and the finding rates are compared after a week
      - answer: keep the seat
        does: nothing changes, and the row closes dropped
    default: run the trial
    by: '2027-01-15'
```

`done/` holds closed rows, so that a key is never used again: the row as filed plus `issue`, `outcome` and, where known,
`closed` (a date or datetime). A done row of which only the Issue is known holds `issue` alone (it may keep `title` and
`facts`).

`factory plan tidy [project]` moves every open row file of the checkout whose Issue is closed (as the server reads it) to
`done/` with those three fields, by `git mv`, and rewrites no edge. It commits nothing: check the folder with `factory plan
check` and land the moves as a plan-only commit. The hygiene pass does the same by itself and pushes the moves as a `chore(plan)` commit to the
default branch; only a failed fix is a finding for a lead, at most one a day.

`factory plan split [docs/plan.yaml] [--plan <name> | --by-prefix] [--out docs/plan] [--verify]` writes the folder from the
file: one plan per key prefix before the first dash, or one plan for all with `--plan`. A stub row goes to `done/`, an edge
to it becomes `'#<issue>'`, the file's header comments become each `plan.md`'s body (other comments are not carried), and the
file is left with `rows: []`. It compares every row read back with the file before it writes; `--verify` prints the count.
The file is left as it was when the folder does not pass `factory plan check` (what the run added
is removed), and when `--out` names another folder than the one beside the file: a trial run. A plan with open rows needs its `plan.md` written first with `name`, `about` and `outcome`: the split keeps that file and refuses the run without it, since the folder would not pass the check.

`factory plan new <project>/<plan> --name <words> --outcome <sentence> [--about <project> ...] [--later [--window YYYY-MM[..YYYY-MM]] [--when <words>] [--after <project>/<plan> ...]] [--template <name> --var k=v ...]`
writes into the checkout it runs in, offline: `docs/plan/<plan>/plan.md` and, with a template, its row files. A new
`plan.md` needs `--name` (one to three words) and `--outcome` (one sentence, also written as `title`); `--about` names the
projects the plan builds, and defaults to the plan's own; `product` is the project, `appetite` and `decided` are
commented prompts. `--later` writes the `later` block; `--window`, `--when` and `--after` (repeatable) fill it and need it. A `plan.md` that is there is kept, and these flags are then refused.

`factory plan promote <project>/<plan>` ends a later plan, offline: it removes the block from `plan.md`, leaving every other line, runs the folder check on the result (an error writes nothing) and prints the commands for the plan-only commit, the push and the sync. A plan with no block, or no folder, is refused (exit 2).

`factory plan shelve <project>/<plan> [--window YYYY-MM[..YYYY-MM]] [--when <words>] [--after <project>/<plan> ...]` makes a plan later, offline: it writes the `later` block into `plan.md` from the flags, read as `plan new --later` reads them (no flags: `later: {}`), replacing a block that is there, and runs the folder check and prints the commands as `promote` does. No folder, or a block that would not change, is refused (exit 2).

A key already used in the folder, `done/` or `docs/plan.yaml` gets the next free `-2` suffix, and the answer says so. Each row carries `template: <name>@<sha7>`, the first seven hex characters of the
sha256 of the template's text, so a later change to a template reaches only later rows.

`factory plan put <project>/<plan> <key> --row @file|- [--dry-run] [--format json|plain]` adds or changes one row of a plan and lands it: it writes `docs/plan/<plan>/<key>.yaml` in a temporary worktree of the default branch, runs the folder check, commits, then runs `factory land` and `factory project sync`, leaving your checkout's files untouched. The answer gives added or changed, the commit, and the row's state and reason. Text already on the branch answers `unchanged` without committing. `--dry-run` only checks; check problems print and exit 2. It refuses a key in `done/`, a plan without `plan.md`, a row whose Issue a lead has started (use `factory issue note`), and a repo whose project file leaves merging to a person. Delete rows with `--folder ... --drop`, or by hand.

`factory plan put <project>/<plan> --folder <dir> [--drop <key> ...]` lands a whole plan in one commit: the folder's `plan.md` and `<key>.yaml` files (other files are the writer's notes). A row on the branch that the folder lacks stays unless `--drop` names it, a key in `done/` is skipped and named, and a changed row whose Issue a lead has started is landed: the lead hears the new facts and the answer names what no longer applies. It then syncs, runs the planning pass and prints the rows added, changed and dropped, the Issues filed, the first to start, rows by seat, the cost (the dollars an Issue of each seat had over 7 days; "no price" where there is none) and the command that stops it. A later plan, and a plan paused on the owner's word, take the rows and file nothing; a closed plan is refused ("land the work as a new plan"). The same folder again is `unchanged`. In a chat the commit ends `Talk: <chat>, message <n>` (or `own idea`), and the landing is told to the chat (`factory thread landed`), which makes the plan the chat's.

A template is `templates/<name>.yaml` in the factory repo, bundled into the CLI: `vars` (`name`, `required` or
`requiredWhen: {<var>: <value>}`, `description`) and `steps`, row skeletons. A step's `key` is relative (the row is `<plan>-<key>`), `{{var}}` is substituted in
every string, `each: <var>` repeats the step once per value of a repeated `--var`, and an edge naming a step's `key` means
its rows (of the same value where both repeat over one variable). A gate with `when: {<var>: <value>}` is written only for
that value, and a var with `values` takes only those.

| Template | Vars | Rows |
|-|-|-|
| `read` | `build`, `figure` | A measurement (`measures` is the figure) that `needs` its build and 7 days; `factory plan check` warns when another row of the folder waits for it |
| `library-release` | `library`, `version`, `consumers` (repeated, optional), `major` (`yes` or `no`), `by` (on a major: the gate's date) | The release (an owner gate on a major), then a bump per consumer behind a release gate. Pass no `consumers` when the release files the bumps itself (the basalt libraries: their release target files one bump Issue per consumer), and the release row is written alone. Write it in the library's repo |
| `expand-contract` | `subject`, `repo` | Expand, switch (with its rollback), contract 7 days after the switch |
| `cutover` | `subject`, `repo` | Runbook, cutover, archive 7 days after it, removal 30 days after the archive |

The facts are a skeleton: fill each `<...>` before the plan lands.

`factory plan check` takes the folder (`docs/plan`), one plan (`docs/plan/<plan>`) or a file inside one; with no path it
takes `docs/plan` when it exists, else `docs/plan.yaml`. It checks the `docs/plan.yaml` beside the folder too (its warnings print only when the whole folder is checked), and ends
with `ok: <path>, <n> rows, <m> done`, then the seat estimate of each plan's open rows (`seats (plan <plan>)`, the lines below). Every error of the folder prints, in whatever plan it sits; a reference to a row it
cannot find is a warning, since the row's plan may not be merged yet. It expects `name`, `about` and `outcome` in the
`plan.md` of any plan with an open row file and of any later plan. A plan with none of the three is an error, as is one with some but not all, or an outcome of more than one sentence. A plan with no open row file that is not later is not asked.

The server serves a folder row as it does a row of `docs/plan.yaml`, and `factory plan show` adds its plan and file
(`--open`: only the rows that are not done, grouped by plan in plain output). A folder
has no row order, so folder rows file by plan, then key, after the file's own rows, each after the rows of the same pass it
waits for. A row is not filed, and `plan show` says why on it, while its file does not parse or while its plan is later,
closed or paused on the owner's word. Its Issue is filed into its plan, from its file: `after`, `needs` (`{row, days, closed: true}` is an `after` edge
with its days), `follows` and `supersedes` become the Issue's edges (source `file:<commit>`), and `gates` its gates (a
`date` gate, an `owner` gate with its `default` and `by`, a `release` or a `pr` gate). A wait whose target has no Issue yet
(a row not filed, a key no plan names, an Issue number that names none) is a pending edge: it holds the Issue, and the queue
says `waits for <project>:<key> to be filed (<why>)`, until the target files and the edge moves to its Issue (fail closed).
A row with something a `docs/plan.yaml` row cannot say (a gate other than a date, `after` beside `needs`, an Issue wait) is
filable once the rows it waits for are done, and its edges and gates hold its Issue from there.

### A work repo's plans

Nothing of the factory is pushed to a work repo (a repo with no `project.yaml`, or `work: true`), so its plans are kept on the factory's host: one bare git repo per project, `<factory data dir>/plan-store/<project>.git`, branch `main`, with no remote, holding the same `docs/plan/` layout. `factory plan put`, both forms, commits there: it starts no `factory land`, and the repo's tree, branches and remote are untouched. The first put creates the store with the `docs/plan/` of the default branch, and from then on the planning pass reads the store for that project, never the branch. `factory project show` names it (`planStore`), and `plan show`, `pause`, `resume`, `close` and `plan check` of a drafts folder work as for any plan.

The store is on one host: a put from any other is refused. Read a file with `git -C <store> show main:docs/plan/<plan>/<key>.yaml`. A chat's agent names a work repo in a row's `repo:` only in a plan of a work repo: a plan of any other repo is pushed.

### A later plan

A `later` block in a `plan.md` frontmatter says the plan is not being built yet. The folder stays the same through promotion, and only that block changes.

| Field | Value |
|-|-|
| `window` | `{from, to}` months as `YYYY-MM`; `to` is optional and not before `from`. A target, never a gate. |
| `when` | What has to be true first, at most 200 characters. |
| `after` | 1 to 5 plans it comes after, each once, as `<project>/<plan>`. |

Every field is optional, so `later: {}` is a whole block. `factory plan check` requires `name`, `about` and `outcome` of a later plan, with or without an open row file. It refuses an `after` that names the plan itself or forms a cycle among the folder's plans, and warns about one of this project with no `plan.md` in the folder.

While a plan is later the server files none of its rows (`plan show` says `plan <project>/<plan> is later: its rows are not filed`), gives it no rank, and tells an Issue that waits for one of its rows that the plan is later. An Issue filed into it (`issue new --plan`) is taken and held with the queue reason `plan_later` ("Later"); one already started runs on. No horizon, runway, KPI, roadmap, duplicate hint or telemetry review counts a later plan. It stays later until the block leaves its `plan.md`.

A block with `after` is also released by its plans: once each is stored, not later itself, and closed or without an open build (an open row file that parses, is no read row and whose Issue has not closed). Plans that wait for each other stay later. A window releases nothing, and a closed plan stays closed.

While a plan is later, a pause of it, set before the block or after, ends at the next pass with a `resumed` event of the factory, so the promoted plan runs. To hold a promoted plan, pause it after its promotion.

### Filing at merge

`plan: {filing: merge}` in `project.yaml` (default `ready`, docs/project.md) files every open folder row of the project on the
first planning pass after its file lands, whatever it waits for: in dependency order within the pass, its waits written as
above. The chain is then one table from the day the plan merges: every wait has a root, and Pulse shows the whole plan. A
filed row is `open` from that pass; `waiting` and `filable` stay for a `ready` project, and for a row in a cycle, which files
none of its rows and is named in the pass's errors (`<project>: cycle: <project>:a -> <project>:b -> <project>:a`). Rows of
`docs/plan.yaml` file as `ready` either way. Switching the setting back files the rest the old way and no row twice: a row
is remembered by project and key.

## When a row is filed

A row is in one of four states, derived on every read and never stored:

| State | Meaning |
|-|-|
| `waiting` | An `after` row is not done (or, with `after_needs: shipped`, closed without shipping: the reason starts `held:`), its `after_days` window has not run out, its `not_before` has not come, its `repo` is not a project the factory knows, or it is in a cycle. The reason says which |
| `filable` | No Issue yet, every `after` row done, its `after_days` window run out, its time come. The next planning pass files it |
| `open` | It has an Issue that is not closed |
| `done` | Its Issue is closed, whatever the outcome. A row whose Issue was dropped or cancelled still releases the rows that wait for it, unless such a row says `after_needs: shipped`. The row carries `outcome` (how the Issue closed), and `factory plan show --format plain` writes `done (<outcome>)`, as `done (cancelled)`, for one that did not ship: its work may live in another Issue, so read that Issue before treating the row as landed, and point the row at the Issue that carries it (`issue: <n>`) |

The planning loop runs on its own; `factory plan pass` runs one now. The Issue is filed with the row's `title`,
`facts`, `kind` and `repo`, and the lead sees `Plan row <key>.` before the facts. The owner or a planning session may
change a filed Issue's facts with `factory issue amend` (`--set <key>=<value>`, or `--facts @file`); a later edit of the
row still reaches the Issue, over what was amended ("After a row is filed"). A row is filed once: its Issue is
remembered by project and key.

## After a row is filed

What a commit changes in a row file reaches its Issue on the sync that reads it, as `plan:<commit>`. Only what changed
speaks: an untouched line (a stale branch that merges) never takes back a verb's word on that wait, and between a verb
and a changed line the later one wins.

| The commit | Before a lead started | After |
|-|-|-|
| edits title or facts | `amended`: the title, and the changed facts alone | a note of the changed facts; the title stays |
| edits `name` | `named`: the Issue takes the short name; a removed line leaves the one it has | the same |
| edits `after`, `needs`, `follows`, `supersedes` or `gates` | the edges and gates of the changed lines are added or taken back | ignored, named in the pass's `errors` |
| edits `seat` | reseated | ignored, named in `errors` |
| adds `checkpoint: gate` | `amended`: the Issue takes the gate, its lead owes a Spec as if filed with it | ignored, named in `errors`; it keeps what it was filed with |
| takes `checkpoint` off | not carried over: the Issue keeps its gate, named in `errors` | the same |
| deletes the file | cancelled as `removed from plan` | a note; the Issue runs on |

A split deletes row `x` and adds rows with `supersedes: [x]` in one commit: whatever waited for `x` waits for each of
them (and still for `x` while its lead works). A move to `done/` or to `docs/plan.yaml` is no deletion. `repo`, `lane`,
`prio` and `kind` are read at filing only. `checkpoint` is read at filing, and a row that gains `checkpoint: gate` gives it to its queued Issue (see the table). Rows of `docs/plan.yaml` get the note of changed facts and
nothing else.

## Pruning

The file holds open rows only. Once a row is `done`, delete it: the filed Issue is remembered in the server's
`planning_filed_rows` by project and key, and a row that is not in the file is no row, so removing it files nothing and
cancels nothing. A key stays taken: the same row written again later is the same filed row, done, not a new Issue. A row
under that key whose title **and** facts both differ from what the Issue was filed with is another row: while that Issue
is closed it is never read as done and never filed, it waits with `key reused: … filed as issue_<n>` (`factory plan show`),
and so do the rows `after` it, until you give it a new key. `factory plan check` reads the file offline and cannot see
this: read `factory plan show <name>` after the sync. The one exception is a done row
that an open or waiting row still names in `after`: a ref to a key that is not in the file is `(no such row)` and waits
for good, so keep that row as a stub (`key` and `issue: <its Issue>`, which adopts the Issue it was filed as) until
the row that waits for it is done too. Once no open or waiting row remains, every done row goes and the file holds `rows: []`: a valid plan.

The project page and the Projects table count a pruned done row as done and in the total when its Issue closed `done`
(`pruned` of `/v1/projects/<name>/plan`); a pruned row whose Issue closed another way counts nowhere.

The planning pass never writes to a repo, so the pruning is a commit of yours. The hygiene `project` probe files one finding
for a project whose plan holds more than 20 done rows that no open or waiting row names in `after`; it names the count and the
keys (`docs/hygiene.md`). It refuses nothing.

## Choosing the seat

A row with no `seat` starts on the seat the light rule (`apps/server/src/domains/leads/light.ts`) names, else on the `lead` row
of `config/roles.json` (sonnet, medium). The rule names the `light` row (haiku, high) for a hygiene finding other than telemetry-lint, kind `docs`, an
unrouted monitor alert, or triage's size `small` with no `gate` and none of the words that keep it off (migration,
security, a public surface, layout on a screen), while the light gate is met (NL38, NL45). The rule `checklist` names the light row for any other
Issue (not an `incident`, no `gate`, size `small`, `medium` or none, never `large`) whose facts pass the light checklist
(`packages/contract/src/light-checklist.ts`: one to five files named, a command in `acceptance`, no open choice, a `not`, none of the
words above or of layout), behind the same gate: if light stops matching the lead row, this rule and triage's `small` turn off; a hygiene finding (not telemetry-lint), kind `docs` and an unrouted alert still start light. It reads the
facts, not the channel, so a hand filing, a plan row, a lead's finding and a loop's Issue get the same answer. A plan row is
sized like any other Issue: its `after` edges are stated and final, and triage is asked for its size and kind only (NL51). A row whose Issue moved up from the light seat never starts light again. `factory issue show` reports the seat
before a lead starts (`leadSeat`, `planned: true`, with the rule's name, or `sizeKnown: false` while triage has not sized it).

Three choices, in this order. Most rows need none.

1. **No `seat`** (the default). The light rule or the `lead` row runs the row, and a lead on the light row that struggles (the four signs of choice 2) is moved up to the `lead` row once. File this unless you know better.
2. **`seat: {role: lead, moveUp: true}`** when you doubt the lead row is enough. The row starts on the `lead` row; if its lead struggles by one of four signs (a second stall, a second refused ship, a regression of its first watch, or `issue block --out-of-depth`) a new lead takes over on the `strong` row (opus, medium). The leaving lead writes a handover (what the Issue needs, what it tried, what failed and why, the state of its branch, what it would do next): an out-of-depth block's `--reason` is it; for the other signs the factory asks the lead once, and a lead that is gone or does not answer leaves its last words. The step is taken once. The same keys on `{role: light, moveUp: true}` give the light step (to the `lead` row, with the lead's last words, no second step).
3. **`seat: {tier: opus, effort: medium, why: "<one sentence>"}`** when the work needs the strongest lead from the first minute: novel hard logic, a design that must hold. `why` is one sentence of at most 300 characters. Only a stated reason starts an Issue above the lead row, whoever files it: without `why`, such a seat files on the lead row with move-up (choice 2), and nothing is refused. `factory plan check` warns on such a row: `a seat above the lead row has no seat.why, so the row files on the lead row with move-up`. The answer of `issue new` and `issue seat` carries `seat`, the one the Issue got, and `seatNotice`, one line on why it is not the one asked for (for an Issue moved up already, the lead row comes without `moveUp`). With a `why`, a `moveUp` beside a seat above the lead row is dropped (there is no row above to take). The answer also carries `seatCost`, one line with what Issues on that tier cost per Issue and in median working minutes over the last 7 days, beside the lead row's; `factory issue show` prints the `why`.

A filed seat otherwise always wins and is never moved up. Two forms, never mixed: `{tier, effort}` (tier `haiku|sonnet|opus`, effort
`low|medium|high|xhigh|max`; never a model id) or `{role}`, a row of the role table; `moveUp` and `why` are the keys either may add.
A role is looked up when the Issue is filed and the result is kept, so a later table change does not move a filed Issue (tier and effort; a row that names a program is read again at the start, and a seat filed on another tier than that row's now is refused then). A tier
or effort outside the lists fails the plan's parse and the last valid plan stays; a role the table lacks at filing time files
nothing, and the planning pass reports `<project>:<row>: seat.role: ...` until it is fixed. `factory issue new --seat '{"role":"lead","moveUp":true}'`
sets the same on a hand-filed Issue (422 naming the field when refused). `factory issue show` reports the asked-for `seat`
(null for the default, with its `why` and `moveUp`) and `ranOn`, the tier, effort and program the latest lead started on.

A row of `config/roles.json` may carry `program`, the id of a lead program profile (absent: `claude-code`); a row naming an id no profile has is refused like a missing role, naming the row. The seat carries the program to the start, `lead_started.seat.program` records it (only when it is not `claude-code`), and a revived lead resumes on the program it started on, never the table's current row. A filed `{tier, effort}` seat names no program. The open tier words (`open-light`, `open-lead`, `open-strong`; `open` is the old word of the first, and reads as it) are the weakest, below `haiku`; only the rows of those names (program `opencode`) use them, and only a `{role}` seat can carry one (a bare `{tier: open-lead, effort}` is refused at filing: it names no program). `factory role get` prints `role`, `tier` and `effort` only.

## Lanes and check tiers

A row's `lane` names a resource that its project caps, and `checks:` and `budgets:` split and bound the gate. Both are
`project.yaml` keys: `docs/project.md` "Lanes" and "Check tiers".

## Adopting an Issue

A row with `issue: <n>` adopts an Issue you filed by hand (`factory issue new`). Nothing is filed for it; the
row is done when that Issue closes, so other rows can wait for it with `after`. An adopted row is `key` and `issue` and
nothing else: `after`, `after_days`, `not_before`, `stable_days`, `repo`, `kind`, `seat` and `lane` are refused on it. Put the order on the Issue
(`--after`), or on the rows that wait for it.

`factory plan unafter --issue <id> --after <id>` (`--after` repeats) removes stored `after` edges (set by `plan after`,
`issue new --after` or a settle) from an open Issue, the mirror of `plan after`. It refuses an edge the Issue does
not have (or one already satisfied), naming it, and then removes none of the set. Removing the last edge lets the next
planning pass start a queued Issue. The removal is recorded as a note on the Issue. A lead's own `issue defer --after`
wait is stored as edges too and is removed here the same way: the next planning pass then wakes the lead, once everything
else it waits for is over. A wait that ends otherwise (a note that wakes the lead) has its unreleased edges and unpassed
gates taken back by that pass.

## Changing an edge

Which command depends on whether the row has an Issue yet (`factory project show <name> --format plain` prints each row's
state):

| Row state | Change the edge by |
|-|-|
| `waiting` or `filable` (no Issue yet) | editing the row's `after` in `docs/plan.yaml`, `factory plan check`, push, `factory project sync --fetch true` (a lead may call it too) |
| `open` (its Issue exists) | `factory issue link <id> --after <id>` / `factory issue unlink <id> --after <id>` on a settling or queued Issue; once a lead has started it, `factory plan after --issue <id> --after <id>` / `plan unafter`. Editing the `after` of a `docs/plan.yaml` row changes nothing now; in a folder row file it reaches the Issue until a lead starts ("After a row is filed") |

`issue link <id>` and `issue unlink <id>` take `--after`, `--needs`, `--follows` or `--supersedes` (ids, comma-separated or
repeated) on a settling or queued Issue; `link` also takes `--days <n>` and `--reason`, and refuses a cycle with its path.
`needs` is released only by a close that shipped and otherwise breaks; `follows` and `supersedes` hold nothing.
`factory issue link <id> --relax <blocker>` turns an open or broken `needs` edge into `after`. For a duplicate, name the
Issue that keeps the work: `factory issue supersede <closed> --by <keeper>`, or `factory issue cancel <open> --by <keeper>`
for one still open; both move the dependents' `after` and `needs` edges to the keeper. A lead's own `issue defer --after`
moves the same way: it is not woken on the close, it waits for the keeper.

`factory issue show <id>` (JSON) lists the Issue's own waits under `edges` (`after`: what it waits on, `before`: the open Issues that
wait on it); `factory read chain --issue <id> --format plain` shows the whole chain around it.

## Splitting a plan into rows

- One row is one change that ships alone: its own lead, review, deploy and verify. If two halves could not be reverted
  or deployed apart, they are one row.
- Rows that are independent carry no `after`. Add `after` only where the second row needs what the first one shipped,
  never to put independent rows in a line: the server runs them side by side when the repo's `leads` allow it. To keep
  heavy rows (Apple builds) from running together while cheap rows run alongside, give them a `lane` (`docs/project.md` "Lanes").
- Write the gate in the row: the row's `acceptance` states the check that proves it done (a command, a test, an
  observable fact), because the lead ships by stating each line met or not met. A lead cannot file an Issue (`POST /issues`
  is the owner's, so `factory issue new` is 403 for a lead's token): an acceptance line never asks the lead to file one. A
  proof that needs a filed Issue names who files it, an Errand for the owner's hands or a row of its own, or states a check
  the lead can run (a scenario test, a read of the deployed read model).
- A lead splits its own work into ordered follow-ups here, not by signal: a signal carries no `after`. It commits rows to
  its repo's plan (a row's `repo` may target another project) and lands them with its change; the server files them, and
  the lead reads them back with `factory plan show <name>` (`project sync` and `show` are a lead's too). To order them
  after an existing Issue, adopt it as a stub row (`key` and `issue`) and name that key in `after`.
- The `facts` carry everything the lead needs. It cannot see this plan or the session that wrote it: exact paths, scope
  limits and any research already verified go in.
- A row that asks the owner for a verdict on how something looks waits until enough is built to judge: place it `after`
  the last row that makes the thing whole.

## An initiative

An initiative is the ordered list of plans toward one outcome. It may span products, and it is a file in its home repo,
beside the plans:

```text
docs/roadmap/<slug>.md
```

The slug is lowercase letters, digits and dashes. The file starts with a frontmatter between two `---` lines; the body
is free text.

| Field | What |
|-|-|
| `name` | required; one to three words, at most 40 characters |
| `outcome` | required; one sentence, at most 200 characters |
| `window` | optional; `{from, to?}`, months like `'2027-03'`: a target, never a gate |
| `plans` | required; 2 to 200 plans as `<project>/<plan>`, first to last, each once |

```markdown
---
name: Own roadmap
outcome: The factory shows where every plan leads
plans:
  - software-factory/demo
  - basalt-ui/charts
---
```

**A group of plans.** Pulse, the letter and `factory read plan-roadmap --format plain` show an initiative as one line that
stands for its plans. It is over when every plan is over, else building when one is, waiting when one waits (for the owner
if any of those does), proving, else later; a later group has no line. Its steps are the build rows of all its plans, and a
plan nobody has written yet keeps it open and counts none. Once over it has one closing card from the cards of its plans
and leaves the page 14 days after its last close.

`factory plan check` on a plan folder reads every `*.md` of `docs/roadmap/`. The schema is
`packages/contract/src/roadmap-file.ts`. The server's sync takes a file of at most 64 KiB, as a plan row file: a larger one
is stored with a `parse_error`; `factory plan check` does not hold that limit.

- **Errors**, printed for every check: a file that does not parse (an unknown field included), a file name that is no
  slug, an `outcome` of more than one sentence.
- **Warnings**, printed when the whole folder is checked: a plan of this project with no folder under `docs/plan/`, a
  plan of a project with no repo on this host, a plan that two initiatives name. Whether another repo holds that plan is
  not checked.

## Checking a plan

Which open Issues and unfiled rows name the same files:

```
factory read chain --paths true --format plain
```

prints one line per overlap (repo, path, the nodes that name it); a path more than 5 % of a repo's open nodes name (three or
more of them) is under `hot` in `--format json` and has no line. It is a planner's hint, never a reason for an `after`
edge. `docs/plan.yaml` and lockfiles are in neither list. From 20 to 27 November 2026 a shared named path was a shared
changed file in 70 of 102 pairs, and named paths found 70 of the 673 pairs that changed a common file.

Before pushing:

```
factory plan check docs/plan.yaml
```

reads the file offline (no server, no token) and prints every problem with its line and column
(`docs/plan.yaml:12:5: ...`), exit 2 when there is one; `-` reads stdin, `--format json` prints the problems as data, and `--home <plan.yaml>` lets a fragment (a file of rows with no other plan around it) name the keys of the plan it joins in its `after`, without holding those rows. It
applies the same schema the server does; a plan with an outcome and open rows but no step that measures it (a row of the `read` template, one with `measures`, or a key ending in `-walk` or `-read`) gets a warning, which never changes the exit code. Where the checkout has a `scripts/public-scan.ts` (a public repo's scan for host
names, home paths and the like), a check of a file or folder also runs it over every plan file, tracked or not, and prints its lines
on stderr as `public scan: <file>:<line>: ...` (with `--format json` they are the `notices` of the answer, and stderr stays empty). Fix them before the push: a plan commit may reach the default branch with
no CI run before it. They never change the exit code.

The check also warns about a lane the repo's `project.yaml` does not declare, a seat above the lead row with no why,
facts that leave their lead short, and a row whose `what` and `change` name paths that exist in another repo under
`FACTORY_REPO_ROOTS` and none that only its own repo holds (add its `repo:`). A warning never fails the check. In this repo alone an open row whose `change` holds 1,200 characters or six numbered steps (a list: six items) is warned as likely over 800 changed lines: split it if a part can ship alone.
After the `ok` line it prints the offline seat estimate and the free width, for example:

```
ok: apps/cli/test/fixtures/elysia-plan.yaml, 12 rows
seats: 12 rows: light 5, lead 7, opus 0; width at landing: 3 free (basalt-server 1, home 1, free-planning-poker 1) (by the checklist)
```

Rows with a filed seat print that role or tier; other rows on the lead row print the checklist items they miss. This is
an offline estimate by `lightChecklist`, not the server's role table or light tripwire. A docs row starts light; an
incident starts on the lead row unless it has a filed seat. An adopted row with no seat starts light; its misses are
the checklist result for its facts (empty facts if absent). A filed `light` role or `haiku` tier counts light, `strong`
or `opus` counts opus, and other seats count lead. A role other than `light`, `lead` or `strong` is printed as filed and
counts lead because the role table is not read. More than one opus row per ten is a warning, not a problem.

Width counts rows with no `after` entries, `after_days` or `not_before` (a folder row also none of `needs` or `gates`, below), grouped by the row's `repo` or the plan's
project name: `project.yaml`'s, else the directory name of the repo's main checkout (the name a `hub/<name>.git` origin gives, where it has one). For stdin, or where neither is found,
the group is `<plan>`. JSON keeps `rows` as a number;
the per-row array is `seats` (`key`, `seat`, `misses`, `filed`), and `summary` carries the seat counts and width. An error
has `seats: []` and no `summary`. A folder check prints the same lines once per plan, `seats (plan <plan>)`, over that plan's open rows: a row with `after`, `needs` or any `gates` entry (date, release, owner or pr) is not free, and a row's `paths` field counts for the path item when it has one. Its JSON carries `plans`, one `{plan, summary, seats}` per plan, and `seats` holds every plan's rows.
`factory plan schema` prints this page. After pushing, `factory project sync --fetch true` reads the remote now and
`factory project show <name> --format plain` prints one line per row (`factory issue list --repo <name> --state open
--format plain` lists the open Issues of the repo).

```
factory project show <name>
```

prints the project's `project.yaml` in force and every plan row with its state, its Issue and, for a waiting row, why:
`after a, b` lists every `after` row not yet done, in `after` order, and a name that is no row reads
`ghost (no such row)` (`after a, ghost (no such row)`). A
plan that does not parse shows `planError` with the file's message and its position in the plan (`rows.3.after.0: ...`), and keeps the last valid plan in force; fix the file
and the next read replaces it. `warnings` lists what is read but retired; the advice on thin facts is `factory plan check`'s alone.

```
factory plan show <name>[/<plan>] [--format plain]
```

is the same rows for a lead: every caller of the read class (a lead's token too) may call it, and `project show` is a lead's too. A row carries its `state` (`open`: its Issue exists and is not closed; `done`: it closed, whatever the outcome, which `outcome` names;
`filable`; `waiting` with its `reason`), its `title`, `kind`, `after` keys and `what` (`facts.what`), so a lead can tell whether
an open row owns a gap without reading the plan from git. The read token gets a 404 for a work project and `private` for a
row target that is one.

A project is a repo with its own `.git` directory directly under a repo root. A linked worktree (`.git` is a file) is
never one, and a stored project whose directory is gone, or is a worktree, is retired on the next sync (`retired` in the
answer): its row is removed and nothing is filed for it; the rows it filed stay recorded.

The server reads the default branch: a plan on a feature branch, or not yet pushed, is not seen. `factory project sync
--fetch true` reads the remote now instead of waiting for the next pass. A plan (or `project.yaml`) that does not parse
is listed under `broken` in the answer on every sync until it is fixed, and named on stderr (`broken: <project> <file>:
<message>`; in `notices` with `--format json` typed); an empty `broken` means every file parsed.

## Seeing the order

```
factory plan graph [path] [--format svg|json] [--home <plan.yaml>]
factory plan graph <project>/<plan> --live [--critical] [--format svg|json]
```

draws a plan file or folder as one SVG, offline like `plan check` (default `docs/plan` when it exists, else
`docs/plan.yaml`; `-` is stdin; a problem exits 2). One plan's directory draws that plan, and a done row only when an
open row names it. `--home <plan.yaml>` resolves the `after` keys of the plan a fragment joins, as it does for
`plan check`. A lane per repo, a card per row, left to right by what comes before it.

`--live` draws one plan folder as the server holds it (`factory read plan-graph`): its rows and the Issues filed into
it, with the same marks plus those of state.

| Mark | Meaning |
|-|-|
| Bar colour and word on a card | The starting seat `plan check` estimates (`seat-light`, `seat-lead`, `seat-opus`); a filed seat prints its own word and adds `seat-set` |
| Thin edge, thick edge | `after`; `needs` (a legacy `after` with `after_needs: shipped`) |
| Long dashes, short dashes | `follows`; `supersedes` |
| Stub above a card | A wait on what is not drawn: another project's or plan's row, an Issue |
| Heavy chain | The longest chain of waits by row count; live only with `--critical`: the longest remaining one by the median working minutes of each seat's tier |
| Dot, clock, face | Free at landing; a date (or days after a close); the owner (`checkpoint: gate`, an owner gate) |
| Box, branch | A release gate; a pull-request gate |
| Filled card | Live: its Issue has closed |
| Cracked edge | Live: the blocker closed without shipping |
| `held`, `stranded` | Live: the root class of what the card waits on (`read ready`) |

The SVG paints only through CSS custom properties (the Console's `--basalt-*` names), so it can be inlined in an HTML
Report. `--format json` prints `nodes`, `edges`, `depth`, `crit` and `free`; with `--live` it prints the server's model.

## Rebasing and replans

Rebasing a plan file with the `plan` merge driver: `docs/operations.md` "Rebasing a plan file". A Replan, the lead's
proposal of changes to the plan: `docs/architecture.md` "Replan".

## What the server does not read

A prose plan file (a `PLAN.md` in any directory, in any repo) is not read by the server and files nothing. Only
the row files of `docs/plan/<plan>/` and `docs/plan.yaml` are a plan. Work described only in prose is not queued: put it in rows, or file the Issue
(`factory issue new`) and adopt it.
