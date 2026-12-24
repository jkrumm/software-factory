---
product: software-factory
name: CI sweep
about:
  - software-factory
  - basalt-ui
  - agent-workflows
  - argo
  - free-planning-poker
  - rollhook
outcome: "A change is proven once: fewer hosted job-minutes and less waiting per merge, with every real red of the last 30 days still caught."
title: "A change is proven once, on the machine that is free, and no gate that caught a fault goes"
decided:
  - date: 2026-12-24
    words: "ofloading ci and the ci itself and the way we handle and orchestrate and the prompts to run CI only when effectively needed or even when we need PR or just master push etc."
---

Hosted CI took about 88,000 job-minutes for basalt-ui, 27,000 for software-factory and 16,000 for free-planning-poker in the 14 days to 24 December 2026 (`factory.ci_runs`). The hosted limit is 40 jobs at once, and basalt-ui's runs waited up to 462 s (p90) for a runner. All repos named here are public, so the price is waiting, not money.

## Bounds

- No paid runner, plan or service (the owner, 24 December).
- A row says which reds of the last 30 days its change would have let through, and how that was counted.
- Most rows for free-planning-poker, argo and rollhook, and all for iris, are in those repos' own sweep plans; one row each waits for them here.
- Merging changes that touch different files without a run is not in this plan: 26 of 364 such reruns in basalt-ui were red in 14 days.
- Every repo that has a pull request keeps it: from 48 (free-planning-poker) to 315 (basalt-ui) of its red runs in 30 days were in suites no lead runs.

## Order

basalt-ui's rows share `scripts/ci-plan.ts` and `.github/workflows/ci.yml`, so they run one after the other. The others are free.
