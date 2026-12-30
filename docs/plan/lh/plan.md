---
product: software-factory
title: Leads and tests run on any machine that joins the mini
name: Lead hosts
about: [software-factory, dotfiles, vps]
outcome: "Leads and tests run on any machine that joins the mini, Linux or macOS, the mini spreads the work, and a machine that leaves loses at most the turn it was in."
decided:
  - date: 2026-12-30
    words: "Yes, start with the VPS"
  - date: 2026-12-30
    words: "I want 50 running leads and most CI offloaded to VPS and MacBook"
---

The mini stays the coordinator: server, database, Console, review ledger, merge line, landing, deploys and every credential.
A joined machine runs leads in capped containers and has no resident program of the factory's own: the mini drives it over
ssh, and each lead speaks to the mini through one forwarded socket that serves only its own Issue.

A lead finds the same there as on the mini: the same image and kit on every machine, the tools that need the mini answered over the
socket, the other public repos readable, and a check that must pass before a machine gets its first lead (lh-parity). What still needs
the mini (docker, a browser, a private repo) moves there with its work saved.

Stage 1 puts leads on the VPS (up to lh-widen, read by lh-read-48h). It starts with two watched leads (lh-first-two) as soon as start, slots, placement, land and review are in; saves, silence and the drill come before there are more than two. Stage 2 makes one host list for leads and steps, joined by one command; it starts
only once lh-read-48h has closed.

A machine is replaceable: its recipe is deploy/leads/ in this repo (a cloud-init file, a room script, the lead image) plus the agent
bundle from dotfiles, sent and checked by the mini. The only thing made by hand on a machine is its Claude sign-in; every other secret
stays on the mini. The same recipe makes a rented server, a VM on a hypervisor, or a VM on the VPS (lh-vm-trial measures that one).

Kill numbers: mini ssh, tunnel and hc together over 0.2 cores for four leads; all leads together over 10 GiB; visible production
latency (measured in lh-switch-on); fewer than four more closed Issues an hour (lh-read-48h). Any one met switches the leads off.
Target (the owner's, 2026-12-24): four more closed Issues an hour over 48 hours with 8 leads on the VPS.

## Layout

The names every row uses. lh-host-leads makes them constants (apps/server/src/kernel/lead-layout.ts); `<i>-<a>` is Issue and attempt; `~` in the container column is the home of its user `lead`.

| On the host, under ~/factory-leads | In the container | Holds |
|-|-|-|
| hub/<repo>.git | /factory/hub/<repo>.git, read-only | the default branch, start commits and branches given back, filled by the mini |
| out/<i>-<a>.git | /factory/out/<i>-<a>.git | what this lead pushes: its branch, refs/factory/saves/<i>-<a>, refs/factory/steps/<i>-<a> |
| work/<i>-<a> | /factory/work/<i>-<a> | the checkout |
| sock/<i>-<a>/ | /factory/sock/ | api.sock; FACTORY_API_SOCKET and FACTORY_SOCKET both name it |
| ref/<repo>/ | ~/SourceRoot/<repo>, read-only | each other public repo at its default branch, else a README saying why not |
| spool/<i>-<a>/ | /factory/spool/ | FACTORY_SPOOL_DIR |
| kit/<sha>/ | /factory/kit, read-only | the release's CLI and shims in bin/, which is first on PATH; the agent bundle in claude/ |
| kit/<sha>/claude/ | ~/.claude, read-only | hooks, skills, agents, rules, settings |
| accounts/<id>/ | ~/account | CLAUDE_CONFIG_DIR; FACTORY_LEAD_ACCOUNT is `<id>` |
| projects/ | ~/account/projects | the sessions, shared by the host's accounts |
| cache/ | /factory/cache | package caches |

A hook exits 0 when `factory` is not on PATH, so a wrong PATH is silent: lh-start's test proves it from inside the argv.
