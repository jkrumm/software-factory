---
product: software-factory
title: "Upkeep plan for software-factory"
decided:
  - date: 2026-12-30
    words: "The bounds below are defaults, this plan's, 2026-12-30. The owner has not set them."
---

# Upkeep plan: software-factory

## Destination

- Figure: an API route's p95 latency as a ratio over that route's own 7-day median, and server errors with no shipped fix. Default, this plan's, 2026-12-30: the same figure, read from the factory's own traces and errors.
- Bound: no route above 5 times its 7-day median for two daily reads. Default, this plan's, 2026-12-30: this bound; the owner has not set it.
- How it is read: the telemetry review over the last 7 days, service software-factory. Default, this plan's, 2026-12-30: the weekly telemetry review over the last 7 days, over the product's services.

## Appetite

- Issues a week: 2, at most 5. Default, this plan's, 2026-12-30: 2.
- Dollars a week: 2 USD, the most the telemetry review may spend in a week. Default, this plan's, 2026-12-30: 2, one review run at its per-run cap.

## Bounds

No-gos: a member files no Issue that touches these. Default, this plan's, 2026-12-30:

- auth
- data migrations

## Members

- Production Analyst: files the telemetry review's findings into this plan, under its own actor, inside the Destination's figure.

## Reviewed

Not yet: the owner has not set or dated the bounds, so no words of his stand here. Until he does, every default above stands as a default, and no bound is the owner's.
