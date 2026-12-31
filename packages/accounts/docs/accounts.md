# Claude Code subscriptions: the account picker

`packages/accounts` is the picker for N Claude Code subscriptions as a library and as the `claude-account` CLI: a registry of
accounts, a per-account quota cache, the rule that says which account a new session starts on (rule v1.9, the
modes of registry v2 as v1.10: §Modes, and the interactive behind step as v1.11), and the logins' health. It is the port of the dotfiles picker (program "subscriptions", `docs/plan.yaml` row
`subs-package`), with the same behaviour behind the same CLI contract. The dotfiles CLI is retired (dotfiles removed
`scripts/claude-account.ts`, issue_3353): the golden outputs in `test/fixtures/parity-golden.json` are its last record.
On the mini the live `claude-account` is this package in the factory's live release, so a deploy or a rollback changes what
every caller runs (§Installing).

## Contract

The verbs, flags, stdout and `--json` shapes, exit codes and file locations are the dotfiles CLI's contract (frozen in the golden, §Tests and parity), so every reader of this
CLI or its files (the statusline, usage tracker, dashboards, the launchers, the factory's admission) keeps working. `claude-account --help`
lists the verbs, `claude-account <verb> --help` one in full; `claude-account --version` prints the package and its commit
(`@software-factory/accounts 0.1.0 (<sha>)`). Exit: 0 ok, 1 negative answer (`session`, `latest`, `health`, `refresh --all`),
2 usage error, 3 `pick` spill, 4 `pick` with an unreadable registry (it still prints `unset CLAUDE_CONFIG_DIR`).
A `--` flag its verb does not declare (in its usage line, or at the start of a detail line) is a usage error before any state is read.

| What | Where |
|-|-|
| Registry | `$CLAUDE_ACCOUNTS_REGISTRY`, else `~/.config/claude-accounts/registry.json` when it exists, else the dotfiles checkout's `config/claude-accounts.json` |
| Quota cache | `~/.cache/claude-accounts/` (`$CLAUDE_ACCOUNTS_CACHE_DIR`): `<id>.sample.json`, `.exhausted.json`, `.auth.json`, `.verified.json`, `.statusline.json`, `.endpoint.json`, `.backoff.json`, `.blocked.json`, `.refresh.claim`, `.relogin-ask.json`, `.relogin-push.json`; `peer-streak.json` and `peer-push.json` (the peer import, one per machine); `feeds.jsonl` (one line per statusline feed: account, the config dir and how it resolved, session id and pid, the figures, `w_refused`; 256 KiB, then `feeds.jsonl.1`) |
| Pick log | `~/.local/share/claude-accounts/picks.jsonl` (`$CLAUDE_ACCOUNTS_PICKS`); usage tracker, the browser extension and the dashboards read it |
| History | `~/.local/share/claude-accounts/` (`$CLAUDE_ACCOUNTS_HISTORY` is the directory): `samples-YYYY-MM.jsonl` and `resets.jsonl` (§History) |
| Mode overrides | `~/.local/share/claude-accounts/modes.json` (`$CLAUDE_ACCOUNTS_MODES`) and its audit `modes.jsonl` (§Modes) |
| Poll log | `~/Library/Logs/claude-accounts-poll.log`: the stdio of the poller (`poll --daemon`, §Operate) and of the detached refresh a pick spawns |
| Test seams | `$CLAUDE_ACCOUNTS_SECURITY_BIN` replaces `/usr/bin/security`; `$CLAUDE_ACCOUNTS_SSH` and `$CLAUDE_ACCOUNTS_HC` replace the peer's adapters (the owner's `reloginAsk` command reads `$CLAUDE_ACCOUNTS_RELOGIN` for its script) |

## The registry

```json
{
  "fable": null,
  "drain": [],
  "accounts": {
    "main": { "dir": null, "plan": "ultra", "homeLanes": ["interactive", "headless"], "enabled": true },
    "bulk": { "dir": "~/.claude-bulk", "plan": "max", "homeLanes": ["bulk"], "units": { "session": 1, "weekly": 1 }, "loginBrowser": "Google Chrome", "enabled": true }
  }
}
```

- `dir: null` is the account of the default `~/.claude` (`CLAUDE_CONFIG_DIR` unset); exactly one account must own it, and a dir
  set to `~/.claude` explicitly would change the Keychain service and look logged out. Any other dir is that account's config
  dir; its login lives in the Keychain item `Claude Code-credentials-<first 8 hex of sha256(abs dir)>`.
- `plan`: `max` (5 h session window and weekly) or `ultra` (weekly only); the legacy `max5x`/`max20x` read as `max` with units by multiple.
  `units` default from the plan (ultra 4 / 2, max 1 / 1).
- `homeLanes`: the lanes whose spawns start here; an exact lane name wins over a `prefix:*` wildcard. `loginBrowser`: the app a
  re-login opens (data for the relogin command). `enabled: false` ships an account dark until its login exists.
- `policy`: the live picking policy (§The policy lab), absent = `v1.11`. `host`: the optional adapters, §The host block.
- `fable`, `drain`, `version` and an account's `mode`: §Modes. Unknown top-level keys are ignored, so a registry with keys this package does not know still reads.
- The ids are letters, digits, `_` and `-` (they name cache files); `spill` is reserved.

## Layout of the package

| Module | What it holds |
|-|-|
| `policy.ts` | The pure rule: types, `pick`, `rank`, `eligible`, `accountWeight`, `modeOf`, `reserveBudget`, `launchAccount`, the sample merge and parsers, `observedReset`, login grades, `dueIds`, `reloginCandidates`. No file, process, network or clock access (`test/policy-pure.test.ts` fails on one); the clock and the random source are arguments |
| `load-model.ts`, `sim.ts`, `lab.ts`, `measure.ts` | Pure: the policy lab (§The policy lab): the measured load model (`load-model.json`), the simulation and `compare`'s verdict, the reports, the measurement `scripts/measure-load.ts` writes |
| `modes.ts` | Pure: the override records, their expiry, `resolveModes` and `applyModes` (§Modes) |
| `history.ts`, `history-store.ts` | The sample line, the reset replay and the forecast (pure); the monthly sample log and the ledger on disk (§History) |
| `status.ts` | Pure: `buildStatus`, its schema, the plain lines (§status) |
| `pool.ts`, `factors.ts`, `factors.json` | Pure: the forecast of the whole pool and the dated usage factors (§Pool) |
| `health.ts`, `health-cache.ts` | Pure grading of one machine's `usage` and `expiry` into health rows (a login row carries `ends_at` and `days_left`); the last rows of both machines as `health.json` in the cache directory |
| `registry.ts`, `paths.ts`, `store.ts` | The registry file, every path, the per-account cache files, the claim and stamp files and the override state file |
| `ports.ts` | The ports: `Spawner`, `HttpGet`, `PeerUsage` |
| `keychain.ts`, `oauth.ts`, `claude-auth.ts`, `spawn.ts` | The adapters: the login item through `security`, the usage endpoint, `claude auth status` (the login verdict) and `claude mcp list` (renews an expired token), processes with a deadline that returns |
| `refresh.ts`, `relogin.ts` | The orchestration over the ports: claim, sample, record; the re-login asks |
| `host.ts`, `owner.ts` | The host block (§The host block): its checks, this machine, the command templates; the adapters behind it: the peer over ssh, the wake notification |
| `onboard.ts` | `add`, `verify`, `remove` (§Onboarding): the registry edit, the three checks, what a removal leaves |
| `cli.ts`, `bin/claude-account.ts` | The verbs; the entry |

## The host block

Everything the package does beyond one machine with plain logins sits behind an optional `host` block of the registry (`host.ts`,
`owner.ts`). **Without the block the package runs one machine: no peer import, no re-login ask, no wake notification, no setup command,
and `health` grades this machine alone with its own login command as the repair hint.** The block is checked at load (a bad one makes the
registry unreadable and names the field); keys it does not know are ignored.

```json
"host": {
  "machines": [
    { "match": "mini", "name": "mini",
      "peer": { "name": "macbook", "ssh": ["<peer-alias>"], "fixedVerbs": true, "herdrCore": true } },
    { "name": "macbook",
      "peer": { "name": "mini", "ssh": ["<peer-alias>"], "herdrCore": true },
      "wake": { "notify": "<local cmd, {message}>" } }
  ],
  "reloginAsk": "<cmd, {id} {reason}>",
  "push": "<cmd, {message}>",
  "reloginFix": "claude-relogin {id} --machine {machine}",
  "afterAdd": "<cmd, {id} {dir} {plan}>"
}
```

| Key | What it does | Seam for tests |
|-|-|-|
| `machines[]` | This machine is the first entry whose `match` (a case-insensitive regex over the hostname) fits, else the first without a `match`; no fit, no peer. `name` is the machine in audit lines and health rows | |
| `peer` | The other machine, reached with ssh (BatchMode, 5 s connect). `refresh` reads its `claude-account usage --json` over ssh once per run (20 s cap) and imports its samples; `health` reads its snapshot. Failed ssh runs in a row are counted (`peer-streak.json`, ended by one ssh success): from the third, the same run asks the peer's herdr-core (`herdrCore` only), `push` goes out once per 6 h (stamp `peer-push.json`) and `health` carries a `warn` reach row for the peer. `bin` is its claude-account (default `$HOME/.local/bin/claude-account`); `fixedVerbs`: its key runs the verbs `account-usage`, `account-snapshot`, `account-snapshot-core` only; `herdrCore`: `health` goes through the herdr-cores first, plain ssh only when none answers (a NOTE line says so) | `CLAUDE_ACCOUNTS_SSH`, `CLAUDE_ACCOUNTS_HC` |
| `wake` | `health --wake` runs `notify` locally when the picture of non-ok rows changed (once per 12 h for the same one). A wake notice counts as sent only when a run of `notify` exits 0 within 30 s; a failed run is named on stderr and runs again next time | |
| `reloginAsk` | `refresh --all` starts it detached for a dead login or one inside its last 7 days: once per 24 h per account, once per hour per machine. How it reaches the human (a browser page, a chat message) is the command's business | |
| `push` | Two senders, both detached, `{message}` at most 300 characters; a push never opens a page. `refresh --all`, for a login that was asked for (`reloginAsk`) and still needs the human: with the ask, then every 6 h (stamp `<id>.relogin-push.json`); a login that works again and ends more than 7 days out gives both stamps back; the message names the account and the reason. Any `refresh` that imports from the `peer`, from its third failed ssh run in a row: every 6 h (stamp `peer-push.json`); the message names the peer, the run count, since when, and whether samples came through its core | |
| `reloginFix` | The repair hint of a `health` row. Absent: this machine's own login command (`claude auth login`, with `CLAUDE_CONFIG_DIR` for another dir) | |
| `afterAdd` | Runs once after `add` wrote the entry and created the directory: machine setup such as rendered settings or MCP registration. `$CLAUDE_ACCOUNT_ID`, `_DIR` and `_PLAN` are set too. A failing command leaves the account registered and `add` exits 1 | |

Commands are shell templates run with `sh -c`; a `{placeholder}` is replaced by the value, shell-quoted (`reloginFix` is shown, not run, and takes it as it is).
`loginBrowser` on an account is data for the `reloginAsk` command. The owner's registry gets the block that keeps what the package did on his
two machines before the block existed (`test/owner-host.ts` is that block, the registry's copy lands with the dotfiles Issue that files it; the CLI tests and the parity fixtures run with it, and the golden outputs of
`health`, `refresh` and `expiry` are unchanged).

## Onboarding

```
claude-account add <id> --plan <max|ultra> [--dir <path>] [--lanes <a,b>]
claude-account verify <id> [--enable]
claude-account remove <id>
```

- **`add`** writes a disabled entry and creates the config directory. The first account of a registry takes the default `~/.claude` (`dir: null`) and the lanes
  `interactive,headless`; every later one takes `~/.claude-<id>` and `bulk`. `units` is never written (it comes from the plan table; the key only overrides).
  The registry is `$CLAUDE_ACCOUNTS_REGISTRY`, else the per-user file `~/.config/claude-accounts/registry.json` (created when there is none), else the dotfiles
  file a machine already uses; a symlink is written through, keys the package does not know stay. It prints the login command for this machine
  and the `verify` command, then runs `host.afterAdd`. It refuses an id that is taken, a plan other than `max` and `ultra`, a dir another account uses and `~/.claude` named explicitly.
- **`verify`** checks on this machine, in order: *login* (`claude auth status` for the account's config dir), *plan* (the tier of its Keychain login item is the registered plan: an account added as `max` whose login is an Ultra
  fails, with the `--plan` to add it again with), *sample* (a weekly quota sample: the usage endpoint with the account's own token, else the account's own cached usage; it lands in the cache). A disabled account is checked all the same.
  `--enable` enables it when all three pass; exit 1 and the registry is left as it is otherwise.
- **`remove`** sets `enabled: false` (no pick, rank or refresh touches it) and lists what it leaves: the registry entry, the config directory, the Keychain login (with the logout command),
  the cache files and the history. Running it again changes nothing. Deleting those is the user's: the package never removes a login or a directory.

`packages/accounts/README.md` takes a new user from nothing to a first pick with two accounts.

## Quota sources

**Quota sources: read-only use of the account's own token for one GET, plus a peer import.** Four feeds; **one weekly figure per account** (§One weekly figure; no usable reading from any source is still `no-sample`), all
written into `~/.cache/claude-accounts/` as one small file per account and kind (`<id>.sample.json`, `<id>.exhausted.json`, `<id>.auth.json`, `<id>.backoff.json`, `<id>.blocked.json`, `<id>.refresh.claim`; no lock, each writer replaces only its own file atomically, windows carry their own timestamps):

1. **Statusline (live, free):** every render gets native `rate_limits` for the
   session's own account; a hook feeds them in with `claude-account record`. While any session runs on an account,
   its numbers are seconds old.
2. **Limit events (instant):** the factory server marks the account exhausted (`markExhausted`, what `claude-account exhausted`
   does) until the reset of the window nearest its ceiling, or else of the fullest window at 50 % or more, the moment a lead is
   refused at its limit (a `limit_stop` hook line). The mark beats any sample that disagrees, so a lagging session's low figure
   cannot reopen the account. No poll needed to learn about a wall. One thing ends it early: the usage endpoint's own 200 answer
   at least 10 minutes after the last refusal with every window under 90 % (`disproveExhausted`), since the refusal then was a
   throttle or was booked on the wrong account (an account at 58 % stood marked out for two days while it answered every
   prompt, 2026-12-20). The proof is kept in the file (`disproved_at`), and the peer's copy of the mark is taken again only when
   it is newer than that (`exhausted_at` of its `usage --json` row). A marked account is due for the endpoint every 5 minutes
   from then on, whatever fresh sample the peer sends (`markNeedsEndpoint`).
3. **Idle accounts:** `GET https://api.anthropic.com/api/oauth/usage` (headers `Authorization: Bearer`, `anthropic-beta:
   oauth-2025-04-20`, as in `fetch_usage.py`) with that account's own Keychain token: service `Claude Code-credentials`
   (default dir) or `Claude Code-credentials-<sha256(abs dir)[:8]>`, read with `security find-generic-password -s <svc> -w`
   (`claudeAiOauth.accessToken`). 0 tokens, no window priming, 10 s timeout, in-process. The token is used for that one
   request and nothing else: never copied, logged, written to the cache or written back to the Keychain (invariant 2: we
   never become co-owner of the login). `utilization` / `resets_at` of `five_hour` / `seven_day` become the sample
   (`src: oauth`). A body with no `seven_day` (the ultra plan's, seen 2026-11-22) carries its weekly figure in the
   `weekly_all` entry of `limits[]` (`percent`, ISO `resets_at`): that becomes the weekly window (`w_src: limits`), so an
   answered call is a sample. Each refresh also writes `<id>.endpoint.json` (`{at, status, outcome, detail?}`; outcome `ok`, `auth` for
   HTTP 401/403, `no-weekly`, `http`, `unreachable` or `no-token`; `detail` the excerpt of a non-200 error body, `error.type: error.message`, the message cut at 200 characters, control characters made spaces, the account's own token removed): what `health` reads to say why a sample is old. Any failure (Keychain locked or denied, HTTP 401/429/5xx, unparseable body) means *no sample* and
   never an auth mark: a locked Keychain or a 429 proves nothing about the login, so the run falls through to the
   `claude auth status` verdict (§Operate, Login keepalive). One failure is repaired instead: **HTTP 401**. The Keychain
   access token of an idle account expires and nothing renews it (seen live 2026-10-25: `me` idle 01:01 to 08:27, sample
   8.5 h old, out of routing). `claude mcp list` for that account's `CLAUDE_CONFIG_DIR` (`ANTHROPIC_BASE_URL` empty, 30 s
   deadline, 0 tokens) makes the binary renew the token in the Keychain, so a 401 runs it, re-reads the token and retries the
   GET once; a second failure is plain "no sample". `claude auth status` no longer renews anything (seen 2026-11-24 on 2.1.331:
   `me` idle 8 h, every GET 401, the sample aged out and the keepalive went red hourly), so it stays the run's login verdict
   only (never run twice) and the auth mark logic is unchanged: only a verdict, a sample or a statusline record moves it, and no token reaches a log or a file. A refresh (a poller attempt and `--all` aside, §The poller) runs
   only when an account's newest sample is older than 10 minutes, or a feed holds the weekly figure above the endpoint's last read, or a held-out reading newer than it (§One weekly figure), or a limit mark stands since 10 minutes (`markNeedsEndpoint`, above), at most once every 5 minutes per account (the claim,
   unchanged), because the endpoint rate-limits per token. **HTTP 403** (the subscription cannot serve requests: a payment problem, a suspended plan; seen 2026-12-18 on `iu`, every GET 403 while `claude auth status` still passed and a peer sample kept the weekly figure fresh) closes the account: the refresh writes `<id>.blocked.json` (`{since, detail}`: the first 403's time and the excerpt) and the account is closed to every lane as `blocked` (§status) while its login verdict is ok (a failed login stays `auth`). Only this machine's own endpoint ends it: a 200 deletes the file; another answer (a 5xx, a 429, no answer) or a peer or statusline sample never does. A blocked account is not skipped for a fresh peer sample: its GET still runs, so the reopening is noticed, at the poller's cadence. A 401 is not this case (it renews the token, above) and a 429 never closes an account. The first 403 of a closure (not the repeats) runs the host block's `push` command once with the account and the excerpt. A 429 is remembered per account (`<id>.backoff.json`, `{until, step}`): no GET before `until`,
   which is the `Retry-After` (seconds or HTTP date, cut to 60 minutes) or, without one, 15, 30, then 60 minutes per consecutive 429; any 200 clears it. A backed-off
   account is not due, a `--all` run still imports the peer and asks `claude auth status`, and `refresh --ids` (the manual retry) asks anyway. `claude -p "/usage"` was the source until Claude
   Code 2.1.310; it now prints an analysis and no longer updates `cachedUsageUtilization`, so it is gone.
   `readClaudeJson` still merges whatever `cachedUsageUtilization` the binary writes during real sessions (newest
   timestamp wins).
4. **Peer machine (import, refresh only):** quota is per account, not per machine, so the other machine's numbers are as
   good as ours. Seen 2026-10-27: a laptop's `me` had no sample for 36 h (idle Keychain access token expired, every GET 401,
   and `claude auth status` in 2.1.311 no longer renews it; `claude mcp list` does) while the server, where `me` is busy, had fresh ones.
   `runRefresh` (keepalive `--all`, a poller attempt and the detached pick-time refresh) first fetches the peer's `claude-account usage
   --json` once (ssh, 20 s cap; §The host block) and turns each row of a locally registered, enabled account into a sample (`src: peer`).
   Each window's timestamp is rebuilt from the row's age (now minus `*_age_s`; null age, null timestamp), so an old
   number is never laundered into a fresh one, and `mergeSample` keeps the newer window (a lower weekly figure of the same window never: §One weekly figure). A full endpoint answer (`src: oauth`) with a weekly window but no `five_hour` drops the stored session half instead of keeping it frozen; the other feeds only omit. A future `exhausted_until`
   is imported as a mark. **Auth state is never imported** (logins are per machine): an account served from the peer still
   gets its own `claude auth status` verdict. An account whose merged sample is now younger than 10 min skips the
   endpoint GET for that run (not one a feed holds above the endpoint or with a newer held-out reading: §One weekly figure) and counts as `fresh` only when this machine's verdict says logged in (no verdict:
   `unresolved`, the keepalive's exit 1). An unreachable or garbled peer is one log line and the run continues
   unchanged. It runs only in the keepalive, a poller attempt and the *detached* pick-time refresh; the synchronous refresh a
   non-interactive pick may wait for skips it, so no pick ever waits on ssh.

### The poller

`claude-account poll --daemon` samples on a steady cadence, one per machine, until SIGTERM. An account a statusline fed in the
last hour is attempted every 10 minutes, an idle one every 30 minutes, each wait times a random 0.8 to 1.2, the first at
start. An attempt is claimed like any refresh and honours the 30 minute auth cooldown, the 5 minute claim and the 429
backoff; it does not wait for the sample to be 10 minutes old. At start and every 60 minutes the slow lane does what
`refresh --all` does (every enabled account, the re-login asks, the health cache); the lines that make that verb exit 1 go
to the log. The registry is re-read on every tick (at most 60 s apart), and a failing step is one line. It writes the
per-account cache files and the health cache only (§Contract, Poll log).

### One weekly figure

Usage only rises inside a weekly window (one reset time, 120 s of slack), and a Claude session that has not made a request
for a while still feeds the statusline its old figure under a fresh timestamp (me2, 2026-12-05: the endpoint read 93 %,
idle sessions of the same week fed 29, 35 and 71 %). So `mergeSample` and `settleWeekly`, applied on every merge and load:

- Only the endpoint (`oauth`: this package's own GET) may lower the figure. A statusline, peer or `.claude.json` reading below
  it is held out, however old the stored figure is and however far below it falls; with a reset time
  missing on either side the two count as one window, unless the stored one is over. A reset that kept its reset time therefore shows once the endpoint reads it
  (a held figure ages, so the account is due for a refresh once its endpoint read is older than 5 min, §One weekly figure below); until then the account reads fuller than it is, never emptier.
- An account whose weekly figure in force is a feed's, more than 5 points above the `weekly_all` of the endpoint's last read in the same window
  (or with a held-out reading newer than that read), is due for the endpoint once that read is older than 5 min (`weeklyNeedsEndpoint`); while the endpoint refuses that read (a dead login's 401), each 5-min tick repeats the GET and the token renewal, so a wrong high feed figure is replaced within one refresh tick plus 5 min, not at the next 10-min sample age. A read with no `weekly_all` limit does not arm it: `settleWeekly` lowers only from that limit, so nothing else is compared.
- A feed reading of the same window at most 1 point under the figure (`ROUNDING_POINTS`: the endpoint rounds a weekly percent up, the statusline to nearest) and not older confirms the figure: `w` stays and the reading dates it (iu, 2026-12-18: endpoint 24, feed 23 for hours). A reading further under stays held out.
- A feed's reading of a window that is already over, under a stored later one, is held out too.
- A feed's weekly reading more than 5 points above the endpoint's last `weekly_all` read of the same window, and more than 0.3 weekly
  points per 5 h point of usage since that read can account for (`weeklyImpossible`; the 5 h usage is the merged live window, a whole window per 5 h when none is live), is never taken.
  Cause (2026-12-05): Anthropic reset `me`'s week early with its reset time unchanged; sessions that had not made a request since
  before it kept feeding the figures of before it (34 % of 4 Dec 10:25Z, 94 % of 5 Dec 14:43Z, replayed seven times until 6 Dec 08:30Z)
  while the endpoint read 0 to 4 %. A raising feed is accepted by the rule above, so this one refuses what the window cannot hold.
  A plan without a 5 h window has only the time bound. The sender is named by `feeds.jsonl` (the quota cache row of §Contract).
- The endpoint's `weekly_all` limit replaces a stored window it was fetched after, and a feed's lower figure of the same window.
  A higher reading from any feed wins, unless the rule above refuses it as impossible.
- A held-out reading that claims to be newer and sits more than 5 points below the figure is a disagreement (`w_held` in the
  sample). For an hour after it, `usage --json` rows name it in `seven_day_disagreement` (`{percent, source, age_s}`, else null),
  the `weekly_all` limit of `status --json` in `disagrees`, and the plain lines say `weekly 93 % (statusline also reads 29 %)`.

## The picker

```
claude-account pick --lane <lane>   # prints "export CLAUDE_CONFIG_DIR=…" or "unset CLAUDE_CONFIG_DIR"; no headroom: prints "spill", exit 3 (the interactive lane lands on the default account instead, step 6, with a warning on stderr)
claude-account rank --lane <lane> [--json]   # the deterministic order of every eligible account (iterated `pick --dry`), a pure read
claude-account usage [--json]       # every account: 5h % (not for Ultra), 7d %, resets, auth ok; a file read
claude-account expiry [--json] [--ids a,b]   # when each login ends (refresh token), graded PASS / WARN / FAIL
claude-account env <id>             # force an account
```

`expiry` rows carry `grade` (PASS > 7 d, WARN <= 7 d or unreadable, FAIL <= 2 d or past), `default`, `severity` (the grade; a
non-default account never exceeds WARN), `tier` and `plan_detected`. `usage` stays a pure file read (the statusline calls it);
`expiry` is the only reader of the Keychain item's timestamps and tier, and no token field is ever read or exposed there.

**Rule v1.11** (2026-12-01; v1.10 plus step 1: the interactive lane serves an account about to lose part of its week before
its home. The steps below are v1.9's as v1.11 runs them; v1.9 = v1.8 plus the 72 h expiring horizon, 2026-11-19: step 1 serves the earliest weekly reset first among accounts resetting within 72 h (`EXPIRING_S`), where it looked 24 h ahead; the 98 % ceiling keeps its own 24 h (`CEILING_EXPIRING_S`); v1.8 = v1.7 plus the drain-to-the-end change, 2026-11-18: `weeklyMax` is 100 in the last 3 h before the reset and step 1 lost its 70 % cap, so an expiring account keeps taking bulk work up to its ceiling; v1.7 = v1.6 plus the step-5 pace guard; v1.6 = v1.5 plus the 5h guards below, 2026-10-30; v1.4 plus expiry-weighted sharing below; ceilings tightened 2026-10-27: `SESSION_MAX` 85 → 90, `WEEKLY_MAX` 90 → 95, to use more of each subscription; v1.3 plus N accounts: where v1.3 took the first match in registry order for every alternative, v1.4 takes the best one; v1.3 = `weeklyMax(x)` 98 while x's weekly window resets within 24 h, else 95, the last points of an expiring window being use-it-or-lose-it, decided 2026-10-27 after `iu` sat idle at 93 % with 14 h to its reset; v1.4 decided the same day when `me2` joined):

```
eligible(x) = enabled ∧ auth_ok ∧ not exhausted ∧ session% < 90 ∧ weekly% < weeklyMax(x) ∧ sample age < 6 h
              (sample > 10 min old, or armed by §One weekly figure: `pick` uses it and refreshes in the background on EVERY lane, interactive
               included, detached and budgeted; a refresh takes a couple of seconds. Only a non-interactive lane
               refreshes an account with no usable sample synchronously; the interactive pick never waits.
               The pick log carries `stale: true`)
pace(x)     = 100 × elapsed share of x's 7-day window (seven_day_resets_at, clamped 0..1)
overPace(x) = eligible(x) ∧ weekly%(x) > pace(x) + 15      # PACE_MARGIN; no weekly reset → never over pace
units(x)    = registry units, else from the plan: ultra {4, 2}, max {1, 1}; legacy "maxNx": k = max(1, N/5) → {session k, weekly 1 + (k−1)/3}
              (max5x {1,1}, max10x {2, 1.33}, max20x {4, 2}); any other plan → {1, 1}
behind(x)   = x resets within 72 h and
              ( unused > points a full 5 h window holds × (hours to reset / 5)      # plan with a 5 h window: SESSION_MAX × the measured weekly points per 5 h point
              ∨ unused − pace so far × hours to reset > 20 )                       # BEHIND_WASTE: what the week ends with unused at its average pace
              with unused = 100 − weekly%(x), pace so far = weekly%(x) / (168 − hours to reset)
session%(x) = x's 5 h percent when its plan has a session window and the sample is < 6 h old, else absent
              (Ultra: always absent; every session% term below is then skipped: no block, no demotion, no session move)
spare(x)    = (weeklyMax(x) − weekly%(x)) × units(x).weekly     # no weekly window → WEEKLY_MAX × units.weekly
weight(x)   = spare(x) / hoursToWeeklyReset(x)^1.5    # URGENCY_EXP; ≥ 1 h; no weekly reset → a full week
best(S)     = the member of S with the highest weight (registry order breaks ties)
share(S)    = a draw from S with probability ∝ weight   # what the CLI uses; `pick --dry` and tests use best(S)
home(lane)  = share(eligible x whose homeLanes claim the lane)
              iu for interactive, headless
              me and me2 for bulk (only the lane named `bulk`; any other lane name has no home and picks by headroom. Factory spawns carry the picked-marker, so `USAGE_LANE=batch` there is only a usage label)
coolSet      = eligible accounts with session% < 80 (SESSION_SOFT_MAX), else all eligible   # a hot 5h window is the last choice, not excluded
                 every step below reads coolSet as "eligible"
pick(lane):
  0. ∃ cool drain account → share(those)   # drain mode (registry `drain`), every lane, weekly ceiling 100
  1. interactive ∧ ∃ eligible x that is behind → x           # v1.11, reason `behind` (soonest reset)
     bulk lane ∧ ∃ eligible x with weekly reset < 72 h → x   # use expiring capacity first (soonest reset); no weekly% cap since v1.8, 72 h since v1.9
  2. eligible(home) ∧ overPace(home) → share(eligible x ≠ home ∧ ¬overPace(x))   # pace guard, every lane
  3. eligible(home) → the eligible x ≠ home with (¬overPace(x) ∨ session%(home) ≥ 60) ∧ session%(home) − session%(x) > 20
                      and the lowest session% (ties by weight); a sibling that shares the lane beats an outsider
                      # balance the 5h windows
  4. eligible(home) → home
  5. share(eligible x ∧ ¬overPace(x), else eligible)   # spill to the accounts with the most room, calm ones first (v1.7)
  6. interactive → iu (Claude Code shows the limit itself; `pick` says so on stderr)
     bulk        → "spill": the caller spills to its IU path
                   (`rd` pauses — Herdr work never spills to IU, agw steps keep their IU path)
```

Why v1.4: with two accounts "the other" was one account, so the first match was the only match. With `me2` the
siblings `me` and `me2` share the bulk lanes, and registry order would have drained `me` while `me2` idled. Headroom
is the weekly points left below the account's own ceiling, scaled by its plan, so a 20x account with the same
percent counts for twice the room. Every threshold and the expiring-capacity step are unchanged. From v1.5 the ranking is
spare per hour to the account's own reset (a reset already past counts as a fresh week), and the CLI's draw is random
(only the outcome reaches the pick log, so a single pick is not reproducible; `pick --dry` and the tests stay deterministic).

Why v1.5 (2026-10-29): the pick log showed `me2` at 67 % weekly with three days to its reset taking about a tenth
of the bulk picks while `iu` and `me` (resets 6-7 days out) took the rest. v1.4's best-headroom pick looked at spare
points only, so an account that expires sooner was no more attractive than one that expires next week, and
argmax sends a whole burst of spawns to one account. v1.5 weighs each account's spare capacity per hour to *its own*
reset (sharpened ×1.5, so a window closing sooner counts for more), and the CLI draws among the home accounts in
proportion to the weights, so a burst spreads instead of landing on one account. Nothing names an account or a plan:
a new subscription is a registry entry, its reset time and quota come from the sample. With `me` and `me2` at
similar 5h load the split at the time was about 49/51; the 5h-balance step (3) still moves work to the emptier
window and keeps overriding the weekly weighting while the 5h loads differ by more than 20 points.

Why v1.11 (2026-12-01): `iu` reached 99 % a day before its reset while `me` sat at 42 % with 45 h left, heading for half a
week unused: only the bulk lanes served expiring capacity, so interactive work ran on `iu` until its ceiling. A week's unused
points can only be spent through its 5 h windows, so the later an account is drawn on, the more is lost. The lab picked the
shape (§The policy lab, finding of 2026-12-01): the step is the interactive lane's alone, because the bulk lanes already
serve the soonest reset and reordering them by who is furthest behind cost 0.4 to 0.8 points of quota. An account is judged
by its week's average pace, not by the 24 h forecast: the pick stays a function of the sample alone, and an account keeps
being served until it has caught up instead of dropping out after one busy day.

Why v1.9 (2026-11-19): `packages/accounts/test/sim.test.ts` runs the rule for three weeks against sticky sessions, a day/night
demand curve and the real reset offsets, and judges it by the weekly % each account reaches at its reset. At demand 0.85× the
pool the 24 h horizon ended iu at 88-92 %, me2 at 88-95 % and me at 64-67 %; 72 h ends iu and me2 at 99-100 % and leaves the slack
on one account (me, about 40 %). Below the pool's size the slack has to land somewhere, and earliest-reset-first lands it on
the fewest accounts. At 1.0× and above both horizons fill every window to 91-100 %. 120 h and 168 h added mid-session walls
(moved sessions) without a better result. The same file models the factory's own choice (`roomLeft`, most room in the tightest
window): it leaves every account at 75-98 % at its reset, which is what 2026-11-18 showed (me 93 % at its reset). The suite
asserts these outcomes, so a rule change that wastes quota fails `make check-fast`.

Why v1.8 (2026-11-18): `iu` reached its reset at 90 % (83 % a day earlier). Eligible under the 98 % ceiling, it was never chosen: step 1
skipped any account above 70 %, the bulk lanes sat on `me`/`me2` at step 4, and 98 % left the last points unspent. Expiring capacity now
has no weekly cap, and the ceiling is 100 in the last 3 h (a wall hit then costs under 3 h).

Why v1.7 (2026-11-18): `me2` went from 43 % to 86 % weekly in a day at 43 % pace and then sat at its wall for days, while `iu`
(which already ends its weeks at 90-98 %) took the rest. Homeless lanes (factory `lead`, `headless` overflow) land in step 5, the only
step without a pace guard, and a lead is a long session that drags its workers onto the account it was drawn for (a Fable account added to it; the pick log cannot separate the two). Step 5 now draws
only among accounts not over pace and falls back to all of them when every candidate is over pace.

Why v1.6 (2026-10-30): all three accounts sat over weekly pace (`iu` 41 % vs 27 % elapsed, `me` 42 vs 18, `me2` 94 vs 68),
so step 3 had no candidate and `me` (5h window a quarter of `iu`'s) took every bulk spawn from 3 % to 99 % in 75 minutes while
`iu` idled at 5 %. A full 5h window is a wall; an over-pace week is a preference (it recovers over a weekend). So (a) the
session move ignores the other's pace once the home 5h is at 60 % (`SESSION_PRESSURE`), and (b) from 80 %
(`SESSION_SOFT_MAX`) an account only takes work when no cooler one is eligible; `SESSION_MAX` 90 stays the hard stop.

Why the pace step (v1.1): on 2026-10-24 `c` picked `iu` at 89 % weekly with about
four days to its reset while `me` sat at 2 %. v1 only leaves home at weekly ≥ 90 %,
so interactive work burned iu's last 11 % while `me` idled. An over-pace home now
yields to an under-pace account (iu 88 % at pace 44 → `me`, reason `pace`). Picks
are per spawn, so no hysteresis. Expiring capacity (rule 1) still wins for bulk lanes.

Why the session step (v1.2): `me`'s 5h window is a quarter of `iu`'s and runs out
fast, so an idle `me` window is capacity that is gone at the next reset. A spawn moves
to the other account when its 5h is more than 20 points emptier (`SESSION_MARGIN`)
and it is not over weekly pace; reason `session`. Within the margin home stays, so
cache and routing remain stable.

Why the refresh is not interactive-exempt (v1.2 text, 2026-10-25): v1.1 left the interactive lane untouched so a
pick could never block or spend anything. That exemption starved an idle account: on a machine where only interactive
picks run (the MacBook) nothing ever refreshed `me`. The refresh itself is cheap (one usage GET or `claude auth status`,
0 tokens), so the lane now spawns the same detached, claimed (5-min budget) background refresh as the others and still
never waits: the pick answers from the cache it has, the next one sees the new sample. The rule itself is unchanged.
The periodic keepalive (§Operate) is the guarantee; the pick-time refresh is the opportunistic second path.

Why these homes: bulk work is steady, unattended and starts a fresh context
per spawn, so each spawn is a free re-pick point. Together they are 63% of Max
spend, which fits `me`'s small session window better than bursty interactive work
does. `me` cannot hold all of it (its weekly is about half of `iu`'s); `me2` takes the share
`me` cannot, and step 5 spills the rest to `iu`, which gains headroom because the bulk work left it.

Every decision is appended as JSONL (`ts, lane, picked, reason, stale`, and `{s, w}` per account id) to `~/.local/share/claude-accounts/picks.jsonl`. That pick log is the dataset for v2 tuning.

**v2 (later, from data):** replace the fixed thresholds with pace.
`projected_w(x) = weekly% + burn_rate(lane mix) × hours_to_reset`. Pick the
account with the most slack left at its own reset, which spends capacity before
it expires. Upgrade `me` to 20x if its weekly stays > 80% two weeks running.

## The order for short weeks

When the pool will not last until the next reset, the three kinds of work stop in an order instead of at random
(`src/short.ts`, the gate `shortHold` in `src/policy.ts`).

- **Purposes.** `research` (a lens or a sweep, `pick --purpose research`), `building` (a lead: every lane but interactive)
  and `you` (the interactive lane). A pick without `--purpose` counts as its lane.
- **When.** Only while the order is on and the forecast (§Pool) says that at the usual pace the pool runs out before the
  next weekly reset of any account. No forecast (under seven days of samples), a week that is enough, or `off`: nothing
  is held, and the picker works as described above. A reset fills the pool and ends it.
- **Ceilings.** On the pool, not on one account: the first of the order stops at 80 percent used, the second at 90, the
  last at 100. A running session is never paused; only a new pick is refused.
- **A refusal.** `pick` prints `spill` (exit 3) and says on stderr which order applies, what still runs and when it ends.
  His own pick (`you` on the interactive lane) still lands on the default account; research from that lane spills too. `rank` and `status` show the held lanes as closed
  (`short-order`), so the factory admits no lead while building is held. A chat he writes in still gets an agent: it is him.
  The open seat does not count a hold as a short week.
- **The setting.** `claude-account order get|set <a,b,c>|on|off`; `status --json` and `GET /v1/accounts` carry it as
  `short_order`, the Console writes it with `POST /v1/accounts/short-order`. Default on, research, building, you. A
  registry `shortOrder` `{on?, order?}` sets another default; what the command stores sits in `order.json` beside the mode
  overrides, on this machine only (no peer sync).
- **Replay.** `claude-account order replay` simulates one week from every recorded state of the last four weeks, with and
  without the order, research taken as 25 percent of the work that is not the owner's.

## Modes

Each account is in one mode (registry v2, rule v1.10; Spec of the `subs-model-v2` row, kept in the history of `docs/plan.yaml`). The mode in force is the live
override (§Overrides), else the account's registry `mode`, else the v1 keys (`drain: [<id>]` reads as drain, `fable: <id>` as
reserve for fable), else normal. `modeOf` (`policy.ts`) is the one place that answers it; `resolveModes` (`modes.ts`) adds the
override and its source, and `applyModes` hands the rule a registry with the live overrides in place.

| Mode | Takes work from `pick` / `rank` | Sampled, login checked |
|-|-|-|
| `normal` | rule v1.9 as above | yes |
| `drain` | first in every lane while its 5h is under `SESSION_SOFT_MAX` (reason `drain`; several share by weight), weekly ceiling 100 | yes |
| `reserve` for `<model>` | `hold: account` (default): last resort for every pick; `hold: allowance`: only inside its reserve budget (§Reserve). The model's launcher lands here | yes |
| `paused` | never (`eligible` is false) | yes |

`enabled: false` stays what it was: an account that is not set up, neither sampled nor checked. The one exception to "never
picked" is the interactive fallback (step 6): it lands on the default account whatever its mode, and Claude Code shows the limit.

### Reserve

A reserve carries `hold: account | allowance` (owner decision 2026-11-19: Fable mode keeps the whole account for the model, and the owner resets
its Fable usage by hand, so the 50-point allowance is not what binds). The default is `account`, and the v1 `fable: <id>` key reads as it.

- **`hold: account`:** the account is the last resort for every pick except its model's launcher, whatever its budget or the time to its
  reset: v1's Fable mode exactly (reason `<model>-reserve`, last in every lane of `rank`, taken only when no other account can take the work).
  It has no budget; `mode` lists it as "holds the account".
- **`hold: allowance`:** the account holds back only the unused part of its model's weekly allowance, below.

The usage endpoint gives the allowance:
`limits[]` has a `weekly_scoped` limit whose `scope.model.display_name` (or `id`) names the model, and `weekly_scoped_shares[]`
gives its `used_percent_of_weekly` and `allowance_percent_of_weekly` (50 for Fable on every account, checked 2026-11-19): the
model's use counts against the weekly limit and resets with it. For `hold: allowance`, with a scoped sample younger than 6 h (`reserveBudget`):

```
unused = max(0, allowance − used)          0 in the last 24 h before the weekly reset (RESERVE_RELEASE_S: the allowance is released)
open   = weekly + unused < weeklyMax       (95, 98 in the last 24 h, 100 in the last 3 h)
```

- Open (`hold: allowance`): the account takes its normal place in the rule; its weight counts only `weeklyMax − weekly − unused`.
- Closed: other work is refused, not even taken as the last resort. Bulk spills; interactive falls back to the default account.
- No fresh scoped sample: the budget is unknown and the account is the last resort, as v1's Fable mode (reason `<model>-reserve`).
- **Launcher:** `claude-account fable` (what `cf` evals) prints the open reserve-for-fable account (eligible, scoped percent under 100)
  with the most unused allowance. None open: the first account of the interactive lane's order (`rank --lane interactive`,
  §The picker) whose Fable allowance is not known to be used up, so the launcher and `c` agree and no account needs to be
  held. It never prints a closed account, except the default account when none is open, with a warning on stderr.
  `cf --account <id>` still wins.

**Where a v1 registry picks differently from v1.9.** By its modes nowhere: `fable: <id>` is `hold: account`
(`test/parity.test.ts`). The interactive behind step (v1.11, §The picker) and the launcher's fallback apply to every registry;
`policy: "v1.9"` switches the step off. Of the modes only a reserve set to `hold: allowance` differs, and only with a fresh scoped sample (the endpoint GET fetches it,
below): inside the budget it takes its normal place (iu, the default, is the interactive and headless home again) where v1.9 put it last;
over the budget it is refused where v1.9 took it as the last resort; in the final 24 h it is a normal account. The scoped sample is still
fetched for `hold: account`: the launcher picks among reserves by it.

The statusline feed carries no scoped limit, so a reserve account is due for one endpoint GET when its `limits_ts` is older than
30 min (`SCOPED_FRESH_MS`), even while its windows are fresh; the 5-min claim still binds (at most 48 GETs a day per reserve
account and machine). A stale scoped number counts the model's use twice (in `weekly` and in `unused`), so staleness costs
room, never the reserve. Samples keep `limits`, `scoped_shares` and `limits_ts` beside the windows; the merge keeps the newer set.

### Expiry

A mode can carry `until`: an ISO time, `reset` or nothing. `reset` (overrides only: a committed file has no time it was set) ends at
the earliest of: the scheduled weekly reset it was set in (`baseline_w_reset`, the sample's reset when set, moved a week on while
it lies in the past), a sample whose weekly reset lies more than a day past it, or an **observed reset** after it was set. A reset
is observed when a written sample's weekly reset moved forward by more than 24 h or its weekly percent fell by 50 points or more
(`observedReset`); `<id>.reset.json` keeps the latest (`{at, w_before, w_reset_before, w_reset_after}`). So a manual reset ends a
drain as a scheduled one does; one that kept the reset time does so once the endpoint reads it (§One weekly figure). A weekly window the recorded reset already closed, read late (its reset time is the closed window's or
earlier, its percent 50 points or more above the cache's), never replaces the cache (`staleAfterReset`) — but only where the recorded reset moved the weekly time on; a fall that kept the reset time closed no window, and the higher reading after it is taken (the cost: a manual reset the endpoint has not yet moved cannot keep out a late old-window reading, which then shows the next fresh sample as a second reset): one reset is one ledger row, and
the next fresh sample is no second reset. An expired override is skipped where it is read, and the next `refresh`, `record` or `mode`
writes it down once: a tombstone (stamped as the record it ends, so an override set later still wins) and an `end` line in `modes.jsonl`. `mode <id> drain`
without `--until` is until reset; the other modes have no expiry by default.

### Overrides

```
claude-account mode [--json]                    # every account: mode, source (override | registry), until, set, why, a reserve's hold (holds the account, or its budget)
claude-account mode <id> <normal|drain|reserve|paused> [--for <model>] [--hold account|allowance] [--until reset|<iso>] [--why <text>]
claude-account mode <id> --clear
```

An override is a record in `~/.local/share/claude-accounts/modes.json` (`$CLAUDE_ACCOUNTS_MODES`), one per account, written
atomically, with one audit line per set, clear, adoption or end in `modes.jsonl` beside it:

```json
{ "version": 1, "accounts": {
  "me2": { "kind": "drain", "for": null, "until": "reset", "why": "empty before the manual reset",
           "set_at": 1795080000000, "set_on": "mini", "baseline_w_reset": 1795370400 },
  "me":  { "cleared": true, "set_at": 1795081000000, "set_on": "macbook" } } }
```

It is a last-writer-wins register per account: the newer `set_at` wins, ties go to the later `set_on`, and a clear is a tombstone
so it wins on the other machine too. `usage --json` carries each account's record as `mode_override`, and the peer import
(`refresh`, both directions) adopts the newer one. On the machine that set it an override shows in `rank` at once; on the other
after its next refresh (the hourly keepalive, or a pick-time refresh). `normal` as an override switches a registry mode off.

### Registry v2

v1 plus two optional fields. `version`: absent, 1 or 2; any other value is "registry unreadable" (`pick` exit 4 with the default
account, every other verb exit 2). `accounts.<id>.mode`: a kind (`"paused"`) or `{kind, for, hold, until, why}`; `for` is required for
reserve and only there; `hold` (`account`, the default, or `allowance`) is for reserve only; `until` is an ISO time. An account's own `mode` wins over `fable` and `drain`, which keep their v1
meaning and check (one account cannot be both).

### `usage --json` (additive)

`usage --json` rows gain `mode` (`{kind, for, hold, until, until_at, why, source, set_at, set_on}`, the mode in force; `hold` is `account` or `allowance` for a reserve, else null), `mode_override`
(the raw record, a tombstone included, or null), `limits` and `weekly_scoped_shares` (as the endpoint gave them, each with
`age_s`, or null; the `weekly_all` entry also `in_force`: true when it is the `seven_day` figure, false when a newer or higher reading superseded it),
`seven_day_source` (the feed the `seven_day` figure came from), `seven_day_disagreement` (§One weekly figure) and `endpoint` (`{outcome, status, age_s, detail?}` of this machine's last usage-endpoint call, or null; `detail` only when the body of a non-200 answer gave one). A row of a blocked account (§Quota sources) also carries `blocked` (`{since_s, detail}`); no other row has the key.
`exhausted_at` (epoch seconds) is when the mark behind `exhausted_until` was made, null without one or for a mark of an older version.
Rows also carry `sampled_at` (epoch seconds of the newest window, the instant `age_s` counts from; null with no window) and
`freshness`, the one staleness rule for every reader, computed from the row's `age_s`: `fresh` up to 600 s (10 min), `aging` up to
1800 s (30 min), `stale` beyond, `none` with no sample. It is not the picker's eligibility (6 h). `session_limit` is false for a
weekly-only plan (Ultra), whose `five_hour` is null.
`health` grades every account except those with `enabled: false`; a row without the `enabled` field (an older peer's) is graded. It grades a row with `blocked` as a `fail` quota row naming the account and the excerpt (no fix: a re-login does not help). Otherwise its quota row names that outcome: "token rejected" only for `auth`, and a re-login is its fix only for `auth` and `no-token`. Every other field is unchanged, and the plain text but for a disagreement.

`claude-account status [--json] [--resets]` is the read model (§status). `usage --json` stays as it is.

With `"fable": "iu", "drain": ["me2"]` and no scoped sample the order is me2 (drain), then me, then iu (fable-reserve) in every
lane; the simulation fills me2 within 3-4 hours and keeps iu under 65 % for the week.

## History

The cache holds only the latest sample of an account, so the package keeps its own record, with no database: two files under
`~/.local/share/claude-accounts/`, written by whichever machine writes the sample (statusline record, endpoint GET, peer import), so a
machine's history is what it saw.

| File | One line per | Fields |
|-|-|-|
| `samples-YYYY-MM.jsonl` | change of a percent or a reset time of one of the account's limits (a reset time that moves by under a minute is the same) | `ts` (epoch ms the values were true: a peer sample keeps the time it was taken, not the time it arrived), `id`, `s`, `s_reset`, `w`, `w_reset` (epoch s), `scoped` (the highest scoped percent, null without an endpoint sample), `src`, `mode` (kind in force), `rule` |
| `resets.jsonl` | observed weekly reset of an account | `key` (account and reset time rounded to 10 min; with `manual` it names the reset), `at` (the scheduled reset, or the first sample that showed it when that came earlier: a manual reset), `reset_at`, `weekly` and `scoped` (the last percent before it), `modes` (the modes seen that week), `rule`, `closed_hours` (hours the account stood at or over its weekly ceiling in that week; a drain's ceiling is 100), `manual` (more than an hour before the schedule) |

A reset is what `observedReset` calls one (§Expiry), judged between two consecutive lines. A manual reset shows twice, the percent
first and the new reset time a sample later: both are one ledger line, and a repeated line, a peer's echo of a
state already logged or a shuffled order add none. A manual reset and the scheduled one at the same reset time are two lines.

Stale feeds make the percent fall too, so a fall seen more than an hour before the schedule is checked: when the old level
(5 points under it or more) is back on the old window within 6 hours, the line is no reset and no part of the week. A fall that
keeps its reset time restarts the week at once, but its ledger line waits until the log reaches 6 hours past it or the reset
time moves on; it is appended by the next reset the writer sees, or by `history`.

The ledger is derived from the log (`replayResets`): `history` brings it up to
date, a writer appends the line of a reset it sees, and a reset that is there is never added again. Nothing is rotated out of the ledger;
the sample log is a file per month and `status` reads the last 40 days. A write to the history is a record, never a gate: a failure
leaves the sample written and the verb running.

```
claude-account history [--json] [--id <id>] [--days n]   # the ledger of the last n days (28)
claude-account history import <file>                      # sample lines (JSON per line) into the log; a line at a time the log has is skipped
```

The import seeds the weeks from before the history existed: a throwaway conversion of usage tracker's quota series
(`make -C ~/SourceRoot/usage-tracker quota DAYS=<n>`) into `{ts, id, s, s_reset, w, w_reset}` lines, run once; it is not shipped.

### Forecast

`forecastWeekly`, method `burn-rate-24h-v1` (`status` names it): the rate is the weekly percent gained over the last 24 hours of the
running week (since its first line when the week is younger, never over less than 3 h), held to the reset. The week is cut at the
running window's start (its reset less 7 days), so a series that reaches back into an earlier window never sets `full_at`.
`full_at_week` is the same time at the average pace of the whole running week (the percent over the hours since its start):
with `full_at` it is the range the limit is likely reached in, and null means that pace does not fill the week.

```
weekly_at_reset = min(100, weekly + rate × hours to the reset)       full_at = when weekly reaches 100 at that rate (the time it did, when it is there)
waste_percent   = 100 − weekly_at_reset        waste_units = waste_percent / 100 × the plan's weekly units   # an Ultra's 2 units weigh double a Max's
```

It is a projection of the burn so far, not of the rule: it does not know the ceiling (95, 98, 100) or a mode, and an account that
the rule holds back reads as one that stops burning. The goal it measures is the one the owner set: every account near 100 % at its reset.

## Pool

`status` also forecasts all accounts together: `forecastPool` (`pool.ts`, method `pool-days-v1`). The per-account forecast
(§Forecast) stays; neither changes a pick.

- **The pool** is every enabled account with a weekly reading whose login works, that is not paused and whose subscription
  answers (no 403): `inPool` in `status.ts`. A reading older than the picker's 6 h still counts. Figures are in weekly
  units (an Ultra's week is 2, a Max's 1). The 5-hour window is not modelled.
- **Use per day** comes from the sample log of the last 14 days, in 24-hour blocks ending now: the rises of each account's
  weekly percent (`weeklyGains`, the load model's reading), each divided by the factor in force then. `quiet`, `usual` and
  `busy` are the 25th, 50th and 75th percentile of the days. Under 7 whole days: `pool` is null and `pool_reason` says why.
- **Ahead**, 28 days, hour by hour: each hour takes the pace times the factor from the account whose reset is soonest; a reset
  records what is left there as expired and fills it; what no account can give is lost.
- **Result**: `days` (what is left at the end of each, `low` at the busy pace, `usual`, `high` at the quiet one, and the
  factor), `expiring` (the same three per weekly reset, without the account's name; `each` names them by id), `runs_out` (the hour the pool is first
  empty at the usual and at the busy pace, or null), `left_now`, and `week_percent`: what seven usual days need of one week's
  capacity at factor 1. For a page that draws it: `past` (what was left every six hours of the last 14 days, from the newest
  sample of each account at that time), `changes` (the dates ahead at which the factor changes) and `each` (per account, at
  the usual pace: percent used now, next reset, the percent that expires there, and the hour it is empty before that).

**Factors** (`src/factors.json`): a list of `{from, to, factor, note}`, ISO times that do not overlap; while one holds, usage
counts `factor` times as much toward a weekly limit. An agent adds a line from the provider's page; the package asks nobody.
A file that does not read is factor 1, `pool.warning`, and the same line on stderr of `status`.

**Lines** (`poolLines`, `buildLines`, `GET /v1/accounts/lines`): the same pace and simulation kept by account and by the
hour, 14 days back and 14 ahead at the usual pace. Each line is `start`, `step_h` and `used` (weekly percent, `now` is the
place of the present); `resets` holds each fall at its exact time with the value `before` it. Every enabled account has a
past; only one in the pool is forecast. `all` is the pool together, 100 less what is left as a percent of its units.

`bun packages/accounts/scripts/pool-replay.ts` makes the forecast as of seven days ago and prints it beside what really
was left. A day outside the band is a finding to report, not a reason to tune the percentiles.

## Offers

`src/offers.json`, kept by an agent from the provider's help pages, since no answer of the provider names a free reset:
`{checkedAt, offers: [{id, kind: reset|price, from, to, accounts: <count>|all, note, words?, source}]}`. A file that does not read
is no offers and a line on stderr of `status`. `status --json` adds `offers`, those that run now, absent when the history was
not read; a reset names `used` (accounts whose ledger has an early reset inside its time) and `maybe_used` (that reset also
falls inside another reset offer's time, or the offer is a reset of one model's usage, which the ledger cannot tell
apart). The factory's hygiene probe `offers` files a finding when `checkedAt` is older than seven days,
and the server raises one Errand per account for an unused reset that ends within 24 hours on an account over 60 % of its week,
between 08:00 and 22:00 host time (`apps/server/src/app/reset-errands.ts`).

## status

`claude-account status [--json] [--resets]`: a file read (no Keychain, no network), computed by `buildStatus` in `status.ts` over the
registry, the cache, the modes in force, the history and the clock, so every display reads one definition of "takes work, and why".

Plain: one line per account, led by the forecast: `me2 drain until reset · weekly 92 % · full Fri 14:00 · resets Sat 18:00` (times are the
machine's local time); a forecast that does not fill the week says `ends at 88 % (0.12 units unused)`; a closed account ends with
`closed: <why>, opens <time>`. `--resets` adds each account's last resets.

`--json` is `STATUS_SCHEMA` (`status.ts`; `test/schema.ts` validates it):

```json
{ "schema": 1, "at": "<iso>", "machine": "mini", "rule": "v1.11", "default_account": "iu",
  "lanes": ["interactive", "bulk", "headless", "other"],
  "accounts": [{
    "id": "me2", "plan": "max", "units": {"session": 1, "weekly": 1}, "enabled": true, "auth_ok": true, "exhausted_until": null,
    "limits": [{"kind": "session", "percent": 51, "resets_at": "<iso>", "age_s": 30, "source": "statusline"},
               {"kind": "weekly_all", "percent": 97, "resets_at": "<iso>", "age_s": 30, "source": "statusline"},
               {"kind": "weekly_scoped", "model": "Fable", "percent": 6, "resets_at": "<iso>", "age_s": 900, "source": "oauth",
                "allowance_percent_of_weekly": 50, "used_percent_of_weekly": 3}],
    "mode": {"kind": "drain", "for": null, "until": "reset", "until_at": "<iso>", "why": "…", "source": "override",
             "set_at": "<iso>", "set_on": "mini", "expired": false},
    "reserve": null,
    "closed": null,
    "lanes": {"bulk": {"open": true, "position": 1, "reason": "drain", "closed": null, "why": null, "opens_at": null}},
    "forecast": {"method": "burn-rate-24h-v1", "weekly_at_reset": 100, "full_at": "<iso>", "full_at_week": "<iso>", "waste_percent": 0, "waste_units": 0, "burn_per_hour": 1.4, "basis_hours": 24},
    "resets": [{"at": "<iso>", "weekly": 99, "scoped": 12, "modes": ["drain"], "rule": "v1.10", "closed_hours": 3.5, "manual": false}] }],
  "pool": {"method": "pool-days-v1", "units": 4, "...": "§Pool"}, "pool_reason": null,
  "health": {"at": "<iso>", "rows": [{"machine": "mini", "id": "me", "check": "login", "state": "warn", "detail": "login ends in 6.9 d",
                                     "fix": "claude-relogin me --machine mini", "ends_at": "<iso>", "days_left": 6.9}]} }
```

- `health` is `claude-account health`'s rows as the last run left them (`health.json`; `null` before the first): `health` writes it on every run and the
  keepalive (`refresh --all`, hourly) writes it too, so a reader that must not reach the peer itself (the factory server) shows the logins of both machines and
  the age of the read (`at`). `status` grades nothing: the state of a row is `health.ts`'s. The file is additive; the parity tests leave it out.

- `lanes` is `interactive`, `bulk`, every exact home lane and `other` (a lane no account claims). `position` and `reason` are `rank --lane`'s
  (test: the order of every lane equals rank's); an account `rank` does not list is closed there.
- `closed` (top level and per lane) is one of `disabled`, `paused`, `auth`, `blocked` (the usage endpoint refuses the subscription with 403 while the login stands: §Quota sources; `why` carries the excerpt, `opens_at` is null, it opens when this machine's endpoint answers 200), `no-sample`, `session-max`, `weekly-ceiling`, `exhausted`,
  `reserve-budget`, `short-order` (per lane only: §The order for short weeks holds the lane's purpose; `opens_at` is the next
  weekly reset): the first that applies, the same checks as `eligible` plus the reserve budget (`closure` in `policy.ts`, tested against `rank`
  over random registries of 1 to 8 accounts). `why` says it in words and `opens_at` when it takes work again as far as the sample says: the 5 h
  reset, the moment the weekly ceiling rises (98 in the last 24 h, 100 in the last 3 h) or the reset, the end of an exhausted mark, the release
  of a reserve's allowance 24 h before the reset. Null when only a person opens it (a login, a mode, `enabled`).
- One quirk of `rank`, kept as it is: with no account open the interactive lane lands on the default account, which `rank` lists as
  `<model>-reserve` when that is a reserve account, whatever its sample says; `status` shows that place as it is.
- `reserve` is `{for, known, unused, budget_left, released}` for a reserve account, `forecast` null without a weekly sample, `resets` the last 8
  ledger lines, newest first. The rule is `RULE_VERSION` (`v1.11`), `v1.11+<policy>` under a policy other than the default (§The policy lab), as the sample log names it.

## The policy lab

```
claude-account simulate [--policy <name>] [--demand <x>] [--accounts <n>] [--weeks <n>] [--seed <n>] [--json]
claude-account compare [--weeks <n>] [--json]
bun packages/accounts/scripts/measure-load.ts [--from <iso>] [--to <iso>]   # re-measures src/load-model.json
```

A **policy** is a named pure function over the picker's snapshot (`pickWith(name, {reg, cache, lane, nowMs, rng, load})`,
`POLICIES` in `policy.ts`). The registry's top-level `policy` names the live one; absent, it is `v1.11`, and a name the build
does not know is refused at load. Every policy is rule v1.9 with its expiring-capacity step varied (`v1.11` adds a step instead):

| Policy | Expiring capacity, before the v1.9 home and spill steps |
|-|-|
| `v1.9` | bulk lanes only: the earliest weekly reset among accounts resetting within 72 h (rules v1.9 and v1.10) |
| `v1.11` | `v1.9`, and the interactive lane serves an account that is behind before its home (§The picker) |

**The sample log's `rule`** is `v1.11` under the default policy and `v1.11+<policy>` under another one, so the reset ledger
records which policy each week ran under; a bare older rule (`v1.10`) ran `v1.9`. `compare` groups the ledger by it (weeks
before 2026-11-19 carry no rule: `unrecorded`).

**Removed (2026-12-26):** The policies `laxity`, `laxity-pure` and `v1.9-cool` and the shadow log are gone. The policies were rejected on 2026-11-19 (the finding below), and `v1.11` has been the default since 2026-12-01. A registry that names one of the three is refused at load. The shadow log, `shadow.jsonl`, was written on every live pick to compare them. You can delete a `shadow.jsonl` left beside the pick log.

### The load model

`src/load-model.json`, bundled into the CLI, measured by `scripts/measure-load.ts` (`measure.ts`) from this machine's records.
Default range: from the day every enabled account has sample lines to now. Measured 2026-11-19 over 2026-10-27 .. 2026-11-19
(2867 sample lines, 1174 picks, 3718 sessions):

| Number | Value | From |
|-|-|-|
| Session length | median 0.67 h, p75 1.8 h, p90 5.2 h, cut at p95 12.9 h | each transcript's first to last write (`<dir>/projects/*/*.jsonl`); a transcript resumed days later is not one running session, hence the cut |
| Burn per running session | 0.0022 Max-weeks per hour | weekly units consumed / session hours |
| Weekly points per 5 h point | Max 0.156 (the sim guessed 0.125); Ultra none | consecutive sample lines inside one 5 h window and one week |
| Demand | 1.16 of the pool's weekly capacity | weekly units consumed per week (a week's running maximum, so feeds that disagree by a point never count twice); a floor, since walls cut the rest |
| Demand curve | 0.42 at 05 UTC to 1.48 at 17 UTC; Sunday 0.76, Monday 1.17 | the consumption spread over the hours between sample lines (at most 6 h back) |
| Lane mix | interactive 14 %, homeless (`lead`, `fan`, the factory's usage lane, agent-gateway lanes) 86 %, `bulk` and `headless` 0 | picks.jsonl lanes classed against the registry |

The pick log holds only the spawns that called `claude-account pick` (since 2026-11-05 mostly interactive and `lead`): the factory's
own account choice does not write it, so the mix is the best the log can tell, not the whole load.

### Compare and the verdict

`compare` runs every policy over demand 0.85, 0.9, 1.0, 1.1, 1.2 and pools of 1, 2, 3, 5 and 8 accounts of mixed plans (`mixedPool`:
an Ultra with the interactive and headless lanes, then Max (`bulk`) and Ultra accounts with staggered resets, the first three at
this machine's offsets), 3 weeks each, 10 seeds per cell, judged on the resets after the first week. A candidate **beats v1.9**
with all three of: more capacity-weighted quota used at reset, the mean paired difference (same pool, demand and seed) above two
standard errors; no more moved sessions over the grid; and no more work blocked than v1.9 in any cell at demand 1.0 or below. The
last is "nothing blocked" read against the pool: a single account blocks about 1 % at demand 1.0 under every policy (with one
account there is no choice to make), so the candidate is held to blocking nothing that v1.9 does not. The baseline stays `v1.9`
whatever the default is.

`compare` also **replays this machine**: from every 12 h of the sample log's last 35 days in which every enabled account has a
line (its weekly percent and reset then), one simulated week on the registry's accounts without their modes, at demand 0.7,
0.85, 1.0 and the measured one, 3 seeds, each policy over the same states and seeds. The row is quota used at reset, capacity
units left unused per week, blocked work and moved sessions.

A moved session is counted once a wall. The moved figures in the findings below date from before 2026-12-26 and were counted the
old way: a session that found no account was counted again on every step it stayed blocked.

**Finding (2026-12-01): `v1.11` is live on the replay, not on the grid.** 70 recorded states:

| Demand | Used at reset, v1.9 → v1.11 | Unused units a week | Blocked | Moved a week |
|-|-|-|-|-|
| 0.7 | 94.27 → 94.44 % | 0.229 → 0.222 | 0.025 → 0.025 % | 5.2 → 5.2 |
| 0.85 | 98.17 → 98.24 % | 0.073 → 0.070 | 0.085 → 0.086 % | 10.7 → 9.8 |
| 1.0 | 99.42 → 99.44 % | 0.023 → 0.022 | 0.633 → 0.635 % | 23.3 → 23.2 |
| 1.159 | 99.86 → 99.86 % | 0.006 → 0.006 | 2.805 → 2.783 % | 71.3 → 70.0 |

The gain is small (the step answers the interactive lane, 14 % of the measured mix, and only while an account is behind), and
the blocked differences are under the lab's tolerance of one session step. On the synthetic grid `v1.11` uses the same quota
(94.44 against 94.45 %, −0.00 ± 0.11 points), blocks no more at demand 1.0 or below and moves 7 % more sessions, so by the grid's
verdict it does not beat `v1.9`: it is the default because the replay of the real pool wastes less and the owner wants interactive
work on capacity that is about to expire. Tried and rejected on the same run: the step on every lane (0.4 to 0.8 points less quota
on the grid), thresholds of 10 and 40 % (blocks more at 0.85, or gains nothing at 0.7), and the 5 h window criterion alone
(it never picks a Max at 42 % with 45 h left). `registry.policy: "v1.9"` switches the step off.

**Finding (2026-11-19, the model above): no candidate beats v1.9, which stayed live; all three are rejected and removed.**

| Candidate | Used at reset (v1.9 94.45 %) | Paired gain | Moved sessions (v1.9 73245) | Blocked at <= 1.0 |
|-|-|-|-|-|
| `laxity` | 94.37 % | −0.08 ± 0.09 points | 67836 (−7 %) | as v1.9 |
| `laxity-pure` | 93.68 % | −0.77 ± 0.13 points | 26494 (−64 %) | as v1.9 |
| `v1.9-cool` | 94.32 % | −0.13 ± 0.11 points | 48574 (−34 %) | as v1.9 |

Why: on the measured load the pool runs at its wall (demand 1.16) and v1.9 already ends nearly every week at 96-100 % from
demand 1.0 up; below 1.0 the slack must land somewhere, and where it lands changes the capacity-weighted total by less than the
seed noise. Laxity's due step answers a fifth to a quarter of the picks at demand 1.0 (3 to 8 accounts), but it changes the
order in which accounts fill, not how full they end: a Max at 0.156 per 5 h point needs about 32 h of full windows, well inside the
72 h horizon that already serves the soonest reset. Without the fixed horizon
(`laxity-pure`) the due step starts an account only when it can just barely fill, so a dip in demand leaves it short: less
quota used, though far fewer sessions moved (the 72 h step piles bulk work on one Max until its 5 h window walls). `v1.9-cool`
keeps v1.9's use within the noise and moves a third fewer sessions; it loses only on the "more used" count.

## The factory server

The factory server reads the accounts through this package, in its own process (`apps/server/src/adapters/planning/accounts-source.ts`):
no `claude-account` call, no copy of the rule, no registry setting of its own (the paths above decide; `CLAUDE_ACCOUNTS_REGISTRY`
moves them). The package stays independent of the server: `claude-account` works with the server down and on a machine without a checkout.

| Library call (`src/read.ts`) | What the server does with it |
|-|-|
| `readStatus({ nowMs, paths, history })` | `status --json` as a value. Each poll stores, per account, the windows beside the lane verdict for `bulk`: open, place, reason, why not, when it opens; `GET /v1/accounts` returns it whole |
| `wallResetAt(row, nowMs)` (`status.ts`) | the reset of the window nearest its ceiling when within 10 points of it: what a lead that ran into a wall waits for |
| `setModeOverride` / `clearModeOverride` | `POST` and `DELETE /v1/accounts/:id/mode`, the owner's (`factory accounts mode <id> <mode> [--until <iso|reset>] [--for <model>] [--why <text>]`); written to the override file, so `claude-account mode` sees it |
| `readQuotaAtResetIn({ from, to })` / `quotaUsedAtResetIn` (`history.ts`) | the figure `quota_at_reset` beside the KPI `queue_wait_p90`: over any span, the capacity-weighted mean of the weekly percent each account stood at when its weekly window reset, from the reset ledger |

What stays the server's: one new lead per quota sample on an account whose 5-hour window is above 70 %,
that a usage sample older than 30 minutes, or a missing one, admits nothing, the 401 mark of an account, and moving a walled lead.

## Installing

- **On the mini** `~/.local/bin/claude-account` links to `~/.software-factory/current/packages/accounts/bin/claude-account.ts` (dotfiles
  `make claude-account-link`), so every `make deploy` and `make rollback` moves it. The release holds the dependencies, so the entry runs as it is.
- **Without the factory** (the MacBook has no checkout): the deploy builds one file beside the CLI entry, `<release>/packages/accounts/dist/claude-account` (`make accounts-bundle`, `ACCOUNTS_OUT=<path>`,
  builds it from a checkout), that runs with bun alone: no checkout, no `node_modules`, the commit baked in. Copy it to `~/.local/bin/claude-account`.
  The package has no runtime dependency outside itself, so the file runs with bun alone; from an empty directory it answers `--version` and `usage --json` (`test/bundle.test.ts`).
- `--version` names the commit from the build, else from the `releases/<sha>/` directory it runs in, else from the checkout.

## Tests and parity

No test reaches the live state files (cache, picks, modes, history, a registry write): `tests/support/state-guard.ts` (preloaded by the root `bunfig.toml`, so run
from the repo root) makes `paths.ts` refuse every default path under the real home, and the run fails on a refusal even when
the code swallowed it.

`bun test packages/accounts`: the ported unit tests of the dotfiles picker (rule, cache files, refresh, login expiry, the CLI against fakes), the
three-week simulation on the guessed load (`sim.test.ts`: it fails when a rule change wastes quota), the policy lab on the measured
one (`lab.test.ts`: the load model's shape and its measurement, the verdict rule, the live ledger rows), the owner's adapters
against fakes and the bundle.
`test/parity.test.ts` runs one fixture registry, cache and clock through this CLI for every verb and lane
(257 cases, each stdout, exit code and, for a writing verb, the files it left) and holds it to `test/fixtures/parity-golden.json`,
what the dotfiles CLI printed when the golden was recorded. The dotfiles CLI is retired, so nothing re-records the golden:
a deliberate change of the contract edits it by hand, in the same commit.

The package's `src` type-checks under the root `noUncheckedIndexedAccess` (the server's program imports it: a lookup of an id that must exist goes through `required`, which throws where the old code would have crashed); its own `tsconfig.json` keeps the flag off for `test/` and `scripts/`, and `make check` runs both.

## Left out on purpose

The spawn integration (`c`, `rd`, `cf`), the keepalive and heartbeat jobs, the statusline hook, the login logistics and the
attribution of usage stay in dotfiles and call these verbs. No new rule, window or account setting
was added by the port (`subs-package`); registry v2 and the modes came with `subs-model-v2` (§Modes). The history, the forecast and the status verb came with `subs-read-model` (§History, §status); the server reads the accounts in-process from `src/read.ts` since `subs-server` (§The factory server), and the Console reads them through the server's `GET /v1/accounts`. The policy lab (`subs-policy-lab`) added policies, the measured load model, `simulate`,
`compare` and a shadow log of live picks (removed, §The policy lab); it does not re-measure the model on a schedule (`measure-load.ts` by hand, and the file is
committed) and judges no policy on live outcomes, which need weeks of a policy actually live. Onboarding (`subs-onboard`) does not run the login itself (it is a browser the user signs in with: `add` prints the command) and
does not delete anything on `remove`; a peer needs no more than ssh and its own `claude-account`, there is no sync service.
