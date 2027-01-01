---
product: software-factory
name: Landing rules
about:
  - software-factory
  - basalt-ui
  - dotfiles
  - ntfy-mac
  - basalt-native-lab
outcome: A change runs only the tests it can break, all tests run once for about ten changes, and 48 hours without movable tests on the mini show whether it holds.
title: Stage one, up to the 48-hour trial
decided:
  - date: 2027-01-01
    words: "Yes lets plan but maybe we review the report and plan first before queueing it already. But yeah theoreetical replay etc. and then 48 hours without tests on the mini would be interesting"
  - date: 2027-01-01
    words: "dann kann man ja auch nur mal alle 10, 15 Commits die CI laufen lassen. Und dann kann die ja einfach reparieren, was falsch war"
chunks:
  Flaky tests: [flaky]
  The quick check: [screens, quick]
  Batches: [batch, cause, watch, red]
  Off the mini: [off, ntfy, native]
  Releases: [site]
  The trial: [figures, trial]
---

The Report "CI, landing and releases: one set of rules" holds the reasons and what other teams do. Its replay of 1 January 2027 ran last week's 479 red runs against the new quick check.
Only the quoted words are his; every other choice is this plan's.

**Order.** The batches run beside the old way first. Then pull requests run only affected tests. Then the trial. One variable and one command go back.

## Stage two, after the trial and his yes

Landing by push without a pull request, releases on a timer from the last green state, a server that takes a broken change back, basalt-ui and all other repos, one page of rules, the Throughput Manager and the hygiene check that hold them.

## Not in this plan

- No develop branch, no merge queue of GitHub, no rented machine, no change for work repos.
- The wait before an agent starts: its own plan.
