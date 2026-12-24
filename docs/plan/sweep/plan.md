---
product: software-factory
name: Sweep
about:
  - software-factory
outcome: The factory server does the same work with far fewer calls, processes and database reads, and its known races and stale texts are gone.
title: The factory server does the same work with far less
decided:
  - date: 2026-12-24
    words: "find good improvements for everything queue them all into the factory heavily optimize the queue maybe not only like millions of small issues but also good bigger ones together"
---

The fleet sweep of 24 December 2026 read this repo with one agent a slice and 16 agents with one question each. A second agent
tried to refute every finding. The rows here are what stood, bundled by the files they touch.

What it found: the server and its Postgres sessions use about 30 CPU hours a day together. Test steps asking for a place or
renewing it are 60 % of all requests, the list of what waits on the owner reads the whole chain four times an answer, and hourly
sweeps start thousands of git processes to look at trees that did not change.

Not here, on purpose: the look of the Console and what its entries mean (a plan for the factory's next form is being written),
who may call what, and deleting recorded data. CPU of the check steps is plan sweep-host.
