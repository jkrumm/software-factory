# The throughput loop

Part of [architecture.md](architecture.md). Paths not starting with `apps/`, `packages/`, `docs/`, `scripts/`, `tests/` or `config/` are under `apps/server/src/`.

The loop (`app/loops/throughput.ts`, `domains/improve/throughput.ts`, `read/throughput-loop.ts`) ranks once a day, with no model, what cost the host's
capacity most over the last 7 days, in minutes, and files the largest cost per project as a signal. It files nothing against the owner's settings
(`leads:`, a lane's cap, the switch, a priority; NL57). The candidates:

- `slot_minutes_per_issue`: slot-minutes per `done` Issue, 25 % above the median of the 14 days before and at least 30 minutes above it over the window's Issues; a figure that prints as the median files nothing. It counts only steps whose name the baseline holds on 3 days; when the others are a quarter or more of the repo's slot-minutes, the finding names them with their minutes.
  A step counts only once its repo recorded that step name on 3 days of the baseline; a repo that records `check-fast` (a whole fast check in one slot,
  what `budgets.fast` measures) takes its median over only the days that recorded one. The ledger's after counts what its before counted.
- `step_peak_mib`: a step tier whose p90 peak is over the project's `budgets.peak` (2 GiB when unset); runs on a maintenance branch (neither `master`/`main` nor a `factory/` branch) are left out; a step other than a `fast` or `full` check counts only once its runs (by name) come from two sessions (a lead's `factory/<issue>-<attempt>` branch is its Issue's one session). The `budgets.peak` breach counts the same steps (two sessions within 7 days) and names the peaking run's step, host, branch, commit and time; `read throughput`'s `slot.peakStep` names the one behind `slot.peakMib`, which counts every step.
- `process_growth_mib`: a process whose footprint grew 1 GiB or more between its first and last notable minute (`isKernelTask`, `isFileEventsDaemon`, `isTransientScanner`, `isCompiler` and
  `SHARED_MEMORY_PROGRAMS` are left out, so `fseventsd` is no finding; so are the owner's own apps, class `owner`). A compiler grows to what it compiles and exits; `step_peak_mib` judges its step, and an earlier finding on one is `unmeasured`.
- `queued_minutes`: the minutes queued Issues waited while the reason alone held them (`factory.queue_alone`, written by the admission pass beside `queue_intervals`, which keeps the first refusing rule only; the lead aim and its pace count as rules), for the binding reasons `memory` and `account` (`WAIT_SUBJECTS`). A window that began before the first such stretch ranks no wait, and a finding filed before it is `unmeasured`. A `claim` or `lane` wait is a cap the
  owner set and is not ranked; a wait behind an `after` edge, a stopped line, a Spec, a drain, the boot grace or the load is not ranked either.
- `tenant_class_mib` and `tenant_growth_mib`: launchd jobs and VMs from `host_class_hours`, filed on `DEFAULT_TENANT_PROJECT` against
  `DEFAULT_TENANT_BUDGET_MIB`, and a tenant 1 GiB above its own 14-day median. A VM with a median above 0 is never a growth finding (`isVmTenant`).

- `kept_home_minutes`: the minutes mini runs queued (`step_costs.wait_ms`) for a stored reason that can be removed (`not_recognised`, `held_after_red`,
  `not_admitted` of `miniCause`; a step that needs the mini is none, by today's `project.yaml` rule or by its newest `stays` row, however old its other rows; nor is a row whose reason today's `remote: true` overrides: a `make` called by its path, files written off the mini, and, with `needs: [network]` too, the network wanted there). `REMOVALS` names who removes each reason and its entry in `docs/ci-patterns.md`:
  a repo's are filed on its project, those only the factory's code can remove, of every project, on the factory.

- `lost_minutes`: minutes closed changes lost, per cause (`factory.way_time`, `domains/improve/lost.ts`; subject = the cause): three ships or 30 minutes
  in 7 days, filed on the factory (`QUEUE_PROJECT`, whose code repairs them) with the products hit. Each cause holds only itself: it neither waits for that project's open
  improvement nor blocks one; the 3-day rule below applies to it too.

- `failed_run_minutes` ended on 31 December 2026 (`LEDGER_KPIS` keeps it): a failed run is mostly a red the change itself made, so the figure followed the work, not the fix. Its stored findings are still read, titled and judged.

- `ci_gate_minutes` (subject = the workflow file): files a finding when a workflow's green CI runs got clearly slower week over week. It compares median minutes over 7 days with the 7 before (`read/ci-gate.ts`, `factory.ci_runs`). Push-shipped projects count each workflow file's push runs; projects with a `via: pr` ship rule count pull request runs of `ciWorkflow`; never both. Runs that stood in for a head's green run, or predate the counting epoch, don't count. A finding needs 20 green runs each week and a new median at least 1.5 times and 2 minutes above the old; cost is the rise times the newest week's runs, target the old median. The Issue names both medians and each week's usual slowest job and median runner wait, saying first when the wait grew by as much as the median. The after is the 3-day post-ship median, `unmeasured` under 20 runs. A project with a `batch` also has its green batch runs read (subject `<workflow> batch`): 5 or more in the week with a median over 15 minutes file a finding whose target is 15, and whose after needs 5 runs.

`step_peak_mib` and `kept_home_minutes` count single runs. After a fix shipped (`lastFixes`; for a step peak also the Issue of a
`budgets.peak` breach) only the runs since then count, in the ranking and in every list of the review's packet, and a step tier needs 3
(`countedSince`). A `slot_minutes_per_issue`, `queued_minutes` or `kept_home_minutes` cost under 30 minutes is not a finding (a step peak needs 1 minute of runs over its budget), nor is any cost the newest 3 days already left behind (a step peak whose tier has no run in them, while the project ran other steps, is left behind too); a `kept_home_minutes` cost also has to be over its target in the newest 24 hours, by the same rules; at most 5 a pass (`kernel/signal-budget.ts`);
a project holds one open improvement. The signal carries the measured before, a target (half a time figure; the median for the per-Issue ratio; the
peak budget for a step), and the query that reads it again.

**The ledger.** A filing is `open`, then `shipped` or `dropped`. `READ_AFTER_DAYS.throughput` (3) days after the ship the loop reads the figure again (`figureOf`): `moved` when it fell by
10 % of the before, else `flat` or `worse`, `unmeasured` when the window is empty. A moved finding leaves the ranking until the window has left the days
before its ship; one that did not is ranked again at once, naming the earlier attempt (`reopens`).

**The Throughput Engineer's review** (`throughputReview`, `domains/improve/throughput-review.ts`). After each nightly pass, and once after a start that follows a
deploy which changed the lead brief, a program or a hook (`ROLLOUT_PATHS`; the paths come from the git history of the factory's checkout up to `FACTORY_VERSION`),
the loop builds a packet in code (the ranking, the step peaks over their budget, the improvements the ledger read lately and the deploys since the last
answer) and asks `agw factory-throughput` (`WORKFLOWS.throughputReview`) for at most five items. A call is claimed in `loop_calls` (loop `throughput-review`, subject
`nightly:<day>` or `rollout:<commit>`), so a replay asks nothing twice, and at most 12 a day. Each item goes through the finder gate and intake like the pass's own improvements and
is written to the ledger with its figure and direction (a figure is one of the packet, so the ledger can read it again 3 days after the ship). A `file` or `next-lever` item on a held subject (`heldSubjects`, what the ranking leaves out)
is filed as nothing, and the packet marks that subject's candidate, step and improvements (`HELD_MARK`); a `revert-ask` or `mute-finder` files an Issue to the repo it names and nothing is reverted or muted.
The cost cap of one call cannot be sent: the CLI reads the packet from stdin only, and agw's `maxCostUsd` is a top-level property of a run's input.

**Changes by hand** (`factory.machine_changes`): an agent or the owner that turns a pace, a limit or a setting records it with `factory change add` and judges it with `factory change judge`.
Its `--limit <limit>[:<project>]` (the words of `issue cures`) makes it that limit's waiting repair for 24 hours; other text is stored with a notice and makes it none.
`factory read changes` lists these with the loop's findings. An order (a queue place, the MacBook's mode) has no figure to judge: `--kind order` or `--kind all` asks for those, and the Console asks for all, for their Undo. Each reads worked, no effect, worse, taken back, waiting or never measured (also after 7 days with no verdict).
An act judged worked, not an imported one, is due once more 7 days after that verdict. The judgment made then is the second reading; the first is kept
(`first` in the view). A second reading of no effect or worse is one line with both figures in the Throughput Manager's packet for 7 days.

**The limit of an hour** (`factory.limit_hours`): what held the factory back, by a fixed rule with no model (`domains/improve/limit-hour.ts`, its marks under `RULE_VERSION`), from
the hour's `wait_samples`, merge windows and CI job spans. The host loop judges each hour once, 90 minutes after its end, and catches up on missed ones. `factory read limits`
lists them; `factory limit correct <hour> --kind --why` (UTC) records what a person or an agent says instead, beside the verdict. The CI cap in the rule is
[`FACTORY_CI_CAP_JOBS`](settings.md). The rules act on no limit; the Throughput Manager, a team member woken by these figures, has its repair filed or ordered
([operations.md](operations.md) "The Throughput Manager").

**The limit of this minute** (`factory.limit_now`, `domains/improve/limit-now.ts`): the same kinds and order over the last 30 minutes of
`wait_samples`, with the live merge line for finished windows (three lands in line, or the oldest there 15 minutes); `ci` is left to the
hour. The host loop looks every minute; another kind takes over only when it fits in two looks five minutes apart. A row per stretch, kept
90 days; the open one is `limit` of `GET /v1/now` and `factory read limit`. No sample or look for 15 minutes reads `unknown`.

**A binding cap** (NL57; `read/retro-settings.ts`): the weekly retro lists every cap below the default that held an Issue queued. Its lead
writes them under "Owner's settings" in the Report and files no signal that changes `leads:`, a lane's cap, the switch or a priority.

**The merge window** (`read/merge-windows.ts`): a repo lands one pull request at a time through `factory merge-lock`. The project page's Setup tab shows what the
last 7 days measured: windows, merges, the median hold, and the median and p90 wait. No rate of what a repo could merge is derived from them (NL59).

`budgets:` in `project.yaml` (`budgetsOf`) make a breach a signal the day it happens, through `selfwatch`; `peak` is also the ranking's step target.
