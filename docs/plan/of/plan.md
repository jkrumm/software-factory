---
product: software-factory
title: Checks run on every machine, the mini has room for leads
name: Offloading
about: [software-factory, basalt-ui, dotfiles]
outcome: "Checks run on the MacBook and the VPS by default, the mini has room for more leads, and every CI improvement is measured and written down."
decided:
  - date: 2026-12-24
    words: "Amazing LETS GO we also need to deeply learn from all those imrpovment cycles and ideas and document for learning and continous improvement of projects and their CI etc. ongoingly"
chunks:
  Quick fixes: [fix]
  Warm boxes: [box]
  Config: [config]
  Split steps: [split]
  Leads' commands: [lead]
  Learning: [learn]
---

## Ground (24 December 2026)

- Steps waited 74.6 hours for a place on the mini in the 24 hours to 24 December 12:20. Part of that ended the same morning with #1939, so of-box-read measures against the week before the switch, not against this figure. The MacBook ran no step in 27 of 58 hours, the VPS in 44 of 72.
- The MacBook is about as fast as the mini on shared steps; the VPS takes 1.4 to 2 times as long and 3 to 4 times the CPU seconds. So: MacBook first, then VPS.
- basalt-native-lab and the other macOS steps stay on the mini. They are what the freed room is for, beside leads.
- The patterns, their figures and their sources: docs/ci-patterns.md.

## Order

The three fix rows and the learn rows need nothing. The boxes come next, off by default until of-box-on. of-lead-typed waits for them.

## Bounds

- The MacBook's places are the owner's: 4 while he works, 8 while he does not.
- Production on the VPS comes first: a box never raises what steps may use there today.
- No dependency on another runner; the reasons are in docs/ci-patterns.md.

## Open

- Since 24 December 11:20 the mini's limit is memory pressure, not places. When of-box-on adds projects, take the steps with the largest peak memory first.
- Other repos take the short config form once basalt-ui has used it for a week: one row a repo.
- The old step path is removed after of-box-read.
- The plan "Lead hosts" (lh) stays later. If of-box-read shows the mini gained less than one core, whole leads elsewhere are the next thing to try.
