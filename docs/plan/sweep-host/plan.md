---
product: software-factory
name: Sweep mini CPU
about:
  - software-factory
outcome: A lead's static checks leave the mini, the steward reads less, and the reads name what leaving the mini really costs.
title: The mini does less work for each lead
decided:
  - date: 2026-12-24
    words: "if we are really facing limits here we need to decrease the loads on the mini for CI even more and let the CI mostly only run on the remote host"
---

The fleet sweep of 2026-12-24 on the mini's CPU: 21 hunters over the step records of seven days, each finding judged by a second
reader.

What it found: without basalt-native-lab, shutterflow and weatherorb the mini's step CPU already fell from 52 hours on 20 December
to 23 on the 24th (up to 22:37, not weighed by how much work there was). Those three took 55 of the 79 hours of the 24th, and the
largest lever for them is Issue 10360. The rows here take what is left in the factory's own files, most of it outside any step.

Not worth a row, measured: another host ranking, admitting every repo by default, a cap on parallel native builds, hooks and shell
start-up, a wider "already green" rule, ending idle sessions.
