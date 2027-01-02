---
product: software-factory
name: Landing rules
about:
  - software-factory
  - basalt-ui
  - iris
  - ntfy-mac
  - basalt-native-lab
  - agent-workflows
  - rollhook
  - free-planning-poker
  - basalt-server
  - dotfiles
outcome: In every repo a change runs only the tests it can break, all tests run once for about ten changes, releases leave on a timer, and the factory finds and repairs what drifts from that.
title: Trial here, then every repo, then the keepers
decided:
  - date: 2027-01-01
    words: "Yes lets plan but maybe we review the report and plan first before queueing it already. But yeah theoreetical replay etc. and then 48 hours without tests on the mini would be interesting"
  - date: 2027-01-01
    words: "dann kann man ja auch nur mal alle 10, 15 Commits die CI laufen lassen. Und dann kann die ja einfach reparieren, was falsch war"
  - date: 2027-01-01
    words: "über alle Repos drüber gehen oder wir müssen auch den Hygiene-Ding da bauen und schauen, dass der Throughput Agent das alles richtig etabliert"
chunks:
  Flaky tests: [flaky]
  The quick check: [screens, quick]
  Batches: [batch, cause, watch, red]
  Off the mini: [off, ntfy, native]
  Quick fixes: [site, fix]
  The trial: [figures, trial]
  Landing and releases: [green, land, back, release, self, standard]
  Every repo: [repo]
  Who keeps it: [hygiene, numbers, manager, page, last]
---

The Report "CI, landing and releases: one set of rules" holds the reasons and what other teams do. Its replay of 1 January 2027 ran a week's 479 red runs against the new quick check. A read of all 36 other repos on the same day gave the rows of stage two.
Only the quoted words are his; every other choice is this plan's.

**Order.** Stage one: batches run beside the old way, then pull requests run only affected tests, then 48 hours of trial. The quick fixes wait for nothing. The mechanics that stay off until a repo sets a key (ld-batch-repos, ld-green, ld-release, ld-hygiene-own, ld-numbers) and the two keepers, which judge only what is turned on (ld-hygiene, ld-manager), are built beside the trial. Iris and basalt-native-lab, which land by push already, turn on their batch as soon as it can be used. So does basalt-ui since 2 January, which keeps its pull requests and proves its picks by its own replay (ld-repo-ui). Everything else that changes how a repo lands or releases waits for the reading of the trial (ld-trial-read), which ships only when its figures are met. Then this repo first, the other repos, and last what keeps the rules.

## Repos that stay as they are

About half of the repos stay: their whole check takes under five minutes, they have no release to bundle, or their deploy is the only real test. Each has its reason in docs/shipping.md (ld-page).

## Not in this plan

- No develop branch, no merge queue of GitHub, no rented machine, no change for work repos.
- The wait before an agent starts, 414 minutes at the median: its own plan, next.
