---
product: <product, its project.yaml name>
title: Upkeep plan for <product>
decided:
  - date: 2026-12-06
    words: "The bounds below are defaults, this plan's, 2026-12-06. The owner has not set them."
---

# Upkeep plan: <product>

## Destination

- Figure: <the figure users feel, in one sentence>. Default, this plan's, 2026-12-06: known production faults with no shipped fix.
- Bound: <the value the figure stays within, and its window>. Default, this plan's, 2026-12-06: none set; the owner sets it. The telemetry review reads the form "no route above <N> times its <D>-day median for <K> daily reads" and sends it to the workflow.
- How it is read: <the source, the window and the count the telemetry review uses>. Default, this plan's, 2026-12-06: the weekly telemetry review over the last 7 days, over the product's services.

## Appetite

- Issues a week: <n>, at most 5. Default, this plan's, 2026-12-06: 3.
- Dollars a week: <usd>, the most the telemetry review may spend in a week. Default, this plan's, 2026-12-06: 2, one review run at its per-run cap.

## Bounds

No-gos: a member files no Issue that touches these. Default, this plan's, 2026-12-06:

- auth
- payments
- data migrations
- a public API
- any file an open row of the repo's other plans names

## Members

- Production Analyst: files the telemetry review's findings into this plan, under its own actor, inside the Destination's figure.
- Basalt Maintainer: files library bumps into this plan, under its own actor. Only for a product that consumes basalt-ui, basalt-server or basalt-config.

## Reviewed

<The date the owner set and dated the bounds, and his words.> Until then every default above stands as a default, and no bound is the owner's.
