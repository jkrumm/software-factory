---
product: software-factory
title: Plan folders and the chain
name: Plan folders
about: [software-factory]
outcome: "Every plan is a folder of row files, filing at merge is the only path, and the old plan file and edge verbs are gone."
---

The factory's own plan (docs/architecture.md, the planning loop files its next Issue). Each file beside this one is a row; a
row whose Issue closed belongs in `done/` (`factory plan tidy`, docs/plan.md "The plan folder").
A taste checkpoint (a row that asks the owner for a verdict on how something looks or feels) waits until there is enough
built to judge, never after the first screens: Console v0 went to him too thin ("everything is missing", 2026-11-08) and
the review moved to console-review. Place one `after` the last row that makes the thing whole, and let its `facts` name
what is still missing.
