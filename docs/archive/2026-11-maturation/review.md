# Review of the maturation cycle of 2026-11-20

Measured on 2026-11-30, ten days after the plan landed. The plan is [README.md](README.md).

**Verdict.** All 49 factory and agw rows before this one closed `done` and their last Watch passed. Of the table's 12 rows, the structural ones were reached and still hold: the cutover code, the domains, the loop wiring, the brief, the evidence tree. The ones that are a size or a habit were missed or have been lost since: `docs/` never reached its target, `architecture.md` is back up 47 % and `docs/plan.yaml` is four times the size it had at the cycle's end. What a check or a test holds stayed; what only the plan asked for grew back. The rows' commits removed 2,173 net lines of source (TypeScript, shell and SQL), and the tree's TypeScript outside tests still ended 422 lines larger.

Columns: **before** is commit `8fa0a18c` (2026-11-20), **end** is `f6d6c84fe` (the last commit of `mat-docs-truth`, 2026-11-21), **now** is `3f12e3c28` (2026-11-30). Between end and now another program (the `ren-*`, `ask-*` and `judge-*` rows) shipped in the same tree, so end shows what the cycle did and now shows what lasted. `[M]`, `[K]` and the other tags name the command in [Commands](#commands).

## Where it stands

| Area | Before | Target | End | Now | Result |
|-|-|-|-|-|-|
| KPIs on the table [M] [K] | 28; 5 with a target; no code acts | 7 with targets, each with what acts | 7 | 7, all with a target, 5 measured | Table met; "acts" not now (below) |
| Issues filed by the loops, 7 days [Y] [F] | 282 of 1,545 (18 %); hygiene 212 | one per repo and pass, with its figure | not read | 87 of 746 (11.7 %); hygiene 36 | Met |
| Ships the gate refused, 7 days [F] | 101; about 70 for a typed sha | the server derives commits | not read | 66; 15 in the three commit-naming classes | Mostly met (below) |
| Lead brief: standing orders; a real first prompt [M] [B] | 26,582 B; 30,422 B (issue_2542); audit: 27.7 KB typical | at most 12 KB | 7,865 B; 12,177 B (issue_2789) | 8,340 B; 11,583 B (this lead) | Met, held by a test |
| Phrases pinned by a test [T] | 40 (audit's count) | fewer | not counted | 25 strings (20 commands, 5 of the HerdrCore constraint), 6 absent forms, orders 2 and 3 byte for byte | Fewer assertions, two stricter pins |
| `factory --help` for a lead [H] | 24.9 KB, about 100 verbs, 39 answer 403 (audit) | the 15 verbs a lead may call | 2,936 B (`mat-lead-cli`'s ship) | 3,105 B, 98 entries | Size and 403s met; the count of 15 was never built |
| `FACTORY_*` names: all; allow-listed; allow-listed in no test and at most 3 docs [M] [E] | 175; 122; 39 (audit: 37) | what the deployed env sets or a doc promises | 146; 86; 9 | 151; 90; 10; the deployed env sets 16 | Partly: `docs/settings.md` now lists every name, so "a doc promises" no longer cuts anything |
| Loops: specs in `main.ts`; `main()` lines [M] [G] | about 20; 1,002 | each spec beside its pass, one interval table | 1 `name:` literal; 431 | 2; 522; 21 loops listed | Met |
| Port interfaces with methods; methods; with one method; `CheckpointStore` [M] | 72; 420; 42; 82 (audit: 418, 43) | workflow and call ledger as one table each | 67; 404; 29; 49 | 68; 426; 26; 44 (`IntakeStore` 48) | Met; the large stores were not in scope |
| Domains; files in `loops` [M] | 8; 26 | 10, no `loops` bag | 10; 0 | 10; 0 | Met |
| Cutover scaffolding: importer lines; shadow names in source; tables [M] [D] | 2,131; 26; 2 | gone | 0; 0; one migration short | 0; 0; migration 1074 dropped 6 tables | Met |
| Markdown, by the audit's set [S] | 611,382 B | about 300 KB | 505,458 B | 596,618 B | **Missed**, then grown back |
| `docs/` on disk; of it evidence [M] | 48,720 KB; 42,268 KB | the archive out of the reading path | 6,160 KB; 0 | 6,628 KB; 0 | Met |
| `architecture.md` [M] | 201,418 B | at most 60 KB (61,440 B) | 62,307 B | 91,439 B | **Missed** by 867 B, then +47 % |
| `docs/plan.yaml`: rows; adopted stubs; bytes [M] [P] | 71 (70 done); 6; 92,097 | open rows only | 69; 18; 130,868 | 214 (135 done, 117 with facts, about 298 KB); 18; 521,867 | **Missed** |

The plan's brief and `docs/` rows are split over several lines here. "Now" was measured before this review's own rows were added to the plan.

### The tree

| Measure | Before | End | Now | Command |
|-|-|-|-|-|
| TypeScript lines, not tests | 129,324 | 129,746 | 145,296 | [M] |
| TypeScript lines, tests | 91,726 | 95,061 | 111,681 | [M] |
| fallow 3.38.1 duplication | 2.25 % | 2.00 % | 1.80 % | [A] |
| fallow dead-code findings | 153 (27 of them duplicate exports, which the later config turns off) | 2 | 0 | [A] |
| Circular dependencies | 0 | 0 | 0 | [A] |

Summed over the commits the rows shipped in this repo: source +39,200 / -41,373 (net -2,173, renames counted on both sides), tests net +2,976, docs and YAML net -11,924 [N]. The four rows of agent-workflows are not in these sums.

### The seven KPIs now [K]

The set changed six days after the cycle built it: the renovation replaced `avoidable_touches`, `specs_not_needed` and `errands_reached_per_100` with `owner_acts`, `errands_reached` and `fix_follow_72h` (compare `kpi-catalog.ts` at end and now). 7 days to 2026-11-30T21:52Z:

| KPI | Target | Now | Window before | On target |
|-|-|-|-|-|
| Owner acts per 100 shipped Issues | at most 2 | 7.08 | 6.46 | no |
| Errands that took the owner, per day | at most 1 | 12.57 | 7.57 | no |
| First verification passes | at least 0.9 | 0.881 | 0.833 | no |
| Fix-follow within 72 hours | at most 0.084 | 1 counted | none | not measured |
| Cycle, median | at most 3 h | 2.30 h | 1.58 h | yes |
| Queue wait, 90th percentile | at most 8 h | 4.96 h | 4.07 h | yes |
| Quota used at reset | at least 0.9 | 2 resets counted | 0.86 | not measured |

**What acts on a broken one is muted.** `factory read finders` [R] shows the friction finders `kpi` (3 of 4 Issues noise), `errand` (5 of 5) and `judge` (3 of 5) muted until 2026-12-13 or 14. The five Issues 3641 to 3645 were cancelled by the session supervising the renovation as duplicates of its plan [I]. A cancel counts as noise (`domains/improve/finders.ts`), and all seven KPIs share the one finder `kpi`. So for two weeks no KPI off its target files anything. No new row: `ren-finders-one-rule-retro` already moves this filing to the weekly retro.

### Ships refused [F]

66 in the 7 days to now, 125 in the 7 days before that, which include the cycle's first days. The three classes that come from naming a commit (`no_commit_named` 10, `commit_not_on_base` 4, "older than this Issue" 1) are 15, against about 70. Two other classes are about the server not finding the commits: "has no origin/<sha>" 7 and "nothing of the branch is on origin/master yet" 6. Per closed Issue the total did not fall: 101 of 1,604 (6.3 %) then, 66 of 721 (9.2 %) now. The largest class is now "the deployed version does not hold the commit" (14).

## What each loop's figure did since `mat-loop-ledger`

Issues filed in the 7 days to 2026-11-30, all after the ledger shipped [Y]:

| Loop | Filed | Done | Figure moved, of done | Dropped | Cancelled | Open |
|-|-|-|-|-|-|-|
| friction | 11 | 1 | 0 | 1 | 9 | 0 |
| hygiene | 36 | 30 | 6 (20 %) | 3 | 0 | 3 |
| selfwatch | 9 | 1 | 0 | 5 | 2 | 1 |
| throughput | 31 | 23 | 6 (26 %) | 6 | 1 | 1 |

- **"Moved" is the only verdict a read shows.** The ledger stores `moved`, `flat`, `worse` or `unmeasured`, or none yet. `loop-yield` counts the first alone, so 24 of hygiene's 30 done cannot be told apart. A finding with no figure is `unmeasured` by construction (`domains/improve/ledger.ts`). Do not read 20 % as "80 % did nothing". `ren-finders-one-rule` and `ren-finders-one-rule-read` already cover figures, verdicts and their read.
- **Throughput's own figures are readable** through the retro's ledger [L]: of 46 entries filed since 2026-11-20 11:00 UTC on its figures, 13 better, 1 flat, 4 worse, 14 unknown, 14 not shipped.
- **Friction and selfwatch mostly filed noise** this week: 10 of 11 and 7 of 9 ended dropped or cancelled. For friction, five of the nine cancels are the duplicates above, so this is not a measure of its findings alone.
- The 30-day window mixes in Issues from before the ledger and is not used here.

## Rows dropped or changed

- **Dropped: none.** The plan of `d83ba1e80` has 51 `mat-*` keys and the file still has the same 51 [P].
- **Facts changed: one.** `mat-docs-truth` (#592, 2026-11-20): the owner asked for a README that teaches the concept first and this implementation last, so the row keeps that order [W].
- **Delivered short of the text:** 11 acceptance lines on 10 rows shipped as `not met` [I]:

| Row | What was not met |
|-|-|
| `mat-capacity-page` | Part of the unread fields stayed: the retro embeds them or the scorecard feeds its text |
| `mat-settings-prune` | Two legacy branches (432 old `step_costs` rows) and `FACTORY_GITHUB_BACKLOG` stay |
| `mat-contract-drops` | `host_samples.memory_used_pct` stays; Issue 3155 waits on a timer to drop it |
| `mat-intake-split` | Touched one guide file for the link check; four stale prose pointers filed as a signal |
| `mat-enums-once` | Guide line anchors drift again; some state subsets stay local |
| `mat-docs-archive` | A few references to deleted paths stay |
| `mat-plan-prune` | 72 KB, not under 60 KB: the open rows alone were 70 KB |
| `mat-arch-loops` (2) | Full gate run only by CI; only interval and workflows generated, some detail cut and not moved |
| `mat-agents-md` | Retired `project.yaml` keys still parsed; `REVIEW.md` unchanged |
| `mat-docs-truth` | Full gate run only by CI; the glossary's terms not each re-verified |

- **Targets no row owned.** "About 300 KB" of docs and "the 15 verbs" were in the table; no row's acceptance carried either number. `mat-lead-cli` shipped "the verbs this token may call", which is what its acceptance asked for.

## What it cost

For the 49 rows [I]: 55 attempts, 70.8 hours of lead working time, $266 as the Issues record it (two Issues' records are partial). 42 rows closed on 2026-11-20, 6 on 2026-11-21, 1 on 2026-11-23. The ship gate refused 7 ships on 6 rows. The owner answered no Decision and ran no Errand; he gave `looks good` on the four Specs. No later Watch of these Issues is a regression. Whether other work had to fix what they shipped cannot be read: fix-follow starts on 2026-11-26.

## Left for a second round

Checked against `3f12e3c28` [X]. Filed rows are in `docs/plan.yaml`.

| Item | Now | Decision |
|-|-|-|
| Ports that throw where the rule says `Result` | 17 methods on 15 non-store interfaces return no `Result`; whether a throw escapes is unchecked | **Filed: `mat2-ports-result`.** A written rule and the code disagree |
| (new) `architecture.md` regrew | 62 to 91 KB | **Filed: `mat2-arch-budget`** |
| (new) Done rows pile up in the plan | 135 done rows | **Filed: `mat2-plan-done-rows`** |
| Split the large stores | `IntakeStore` 48, `CapacityStore` 46, `CheckpointStore` 44, `LeadStore` 33, `ImproveStore` 29, `ErrandStore` 28 | Not filed: each has one implementation and no measured cost. `LoopStore` and half of `CheckpointStore` went with the domain split |
| One Errand ending in place of four | 6 stored kinds | Not filed: no read shows a cost, and the renovation is changing who raises and closes Errands |
| One row for the owner's presence | 2 tables, 5 store methods | Not filed: the two hold different facts (his Console visit, whether the MacBook is up) |
| The forwarders of `app/checkpoints-uses.ts` | 24 in a 77-line file | Not filed: not worth a lead |
| 13 stores built per transaction | 13 stores and 2 readers | Not filed: no measured cost |
| The light seat's and the reviewer's tripwires | Both have verdicts: the light one is `met`; the cheap reviewer `takesAll`, its 3-day window unbroken [Q] | Not filed: both are standing guards that take the cheap seat back, not a finished rollout |

Already covered elsewhere and so not filed: the loops' verdicts and read (`ren-finders-one-rule*`), the muted KPI finder (`ren-finders-one-rule-retro`), the guide, README and the archive's removal (`ren-guide-*`, `ren-readme-*`, `ren-docs-archive-out`).

## What the procedure should change

For "How the cycle ran", and for the skill of `mat-skill`:

1. **Commit the counting script with the baseline.** The table gave numbers and no command. This review rebuilt them: most match to the byte (201,418; 175; 122; 2,131; 28; 1,002), the port and settings counts are off by one or two, and the 611 KB turned out to be a particular file set (guide, README and `docs/*.md` without `accounts.md`) found by trying sets. "40 pinned phrases" and "39 verbs answer 403" could not be re-run.
2. **Give every target a holder before the first row files.** The brief (a test) and `AGENTS.md` (a probe) are still under budget: 11,583 B and 8,665 B. `architecture.md`, the Markdown total and the plan had a number and no holder, and all three grew. A target with no holder is a snapshot; say so in the table or give it one. Prefer a finding to a gate.
3. **Every number in the target column belongs to one row's acceptance.** Two did not, and both were missed with every row `done`.
4. **Count net lines.** "Remove mechanisms, add none" had no row for it. Rows that removed 2,173 net lines sat in a tree that grew.
5. **Measure twice:** at the end commit, then after a week. One column would have credited the cycle with the regrowth or hidden it. `after_days: 7` is right; name the end commit in the review row's facts.
6. **Say what the review can read.** A row that promises "what each loop's figure did" needs a read that shows every verdict, in the cycle's own rows.
7. **A cycle run beside another program needs one owner of the figures.** The KPI set was replaced within a week, and the supervisor's cancels as duplicates muted the loop the cycle had wired to it.

What worked and should stay: measuring before reading, one audit contract per area, rows with file and line plus "re-check before acting", friction removals first, and documents last. 42 of 49 rows closed on the day the plan landed.

## Commands

All run on 2026-11-30 between 21:52 and 22:05 UTC. The reads are live and roll with their window.

| Tag | Command |
|-|-|
| [M] | `bash measure.sh <tree>` on each of the three commits (scripts below) |
| [S] | in a tree: `cat docs/guide/*.md README.md $(ls docs/*.md \| grep -v accounts) \| wc -c` |
| [A] | in a tree: `fallow dupes --format json \| jq .stats`, `fallow dead-code --format json \| jq '.total_issues, .summary.circular_dependencies'`, the binary of fallow 3.38.1 for all three, each tree with its own `.fallowrc.json` (the first one's has fewer entry points, ignores no dependency and leaves `duplicate-exports` on) |
| [N] | for each commit in `shipping[].commits` of every accepted ship in `factory issue show <id> --format json`: `git show --no-renames --numstat <sha>`, merges skipped, generated files, lockfile and evidence left out; test paths are `test/`, `tests/`, `.test.`, `.spec.`, `/e2e/` |
| [K] | `factory read kpis --days 7` (the window before is the second value of `history`) |
| [Y] | `factory read loop-yield` (the 7-day window) |
| [F] | `factory read friction --days 7` (`issues`, `closed`, the `ship_refused:*` counts and their `previous`) |
| [R] | `factory read finders` |
| [L] | `factory read retro --days 7 --format json`, its `ledger`, filtered to `filedAt >= 2026-11-20T11:00` and the kpis `queued_minutes`, `step_peak_mib`, `failed_run_minutes`, `slot_minutes_per_issue`, `process_growth_mib`, `tenant_growth_mib` |
| [Q] | `factory read seats --days 14 --format json`, its two `tripwire` objects |
| [I] | `factory issue show <id> --format json` for each row's Issue (`factory project show software-factory --format plain` maps keys to Issues): `outcome`, `shipping`, `insights`, `artifacts`, `asks`, `errands`, `timeline` |
| [H] | `factory --help \| wc -c` in a lead's session; entries are the comma-separated names it lists |
| [B] | the first user message holding the standing orders in the lead's transcript: `zstd -dcq <transcript> \| jq -R 'fromjson? \| select(.type=="user") \| .message.content \| select(type=="string" and contains("# This Issue")) \| utf8bytelength' \| head -1` (`cat` for a live one) |
| [T] | reading `apps/server/test/leads/domain.test.ts` at `3f12e3c28` |
| [E] | `cut -d= -f1 ~/.config/factory/env \| grep -c '^FACTORY_'` (names only) |
| [G] | `awk '/^(export )?(async )?function main\(/{s=NR} s&&/^}/{print NR-s+1; exit}' apps/server/src/main.ts`; `factory loop list` |
| [D] | `cat apps/server/migrations/1074_drop_unused_tables.sql` |
| [P] | `factory project show software-factory --format json` for row states; `git show <commit>:docs/plan.yaml` for the keys; the 298 KB is the JSON size of the done rows that are not stubs |
| [W] | `git log -G'mat-' -- docs/plan.yaml`, and for every commit to the file since `d83ba1e80` a comparison of each `mat-*` row's parsed value before and after (rows reduced to stubs aside) |
| [X] | a read-only search agent over `3f12e3c28`: methods counted by brace matching in `domains/*/ports.ts`; `grep -cE "postgres[A-Za-z]+Store\(tx\)" apps/server/src/compose-store.ts`; `wc -l apps/server/src/app/checkpoints-uses.ts`. Its store counts match [M]; its other counts were not re-run |

<details>
<summary>measure.sh</summary>

```bash
#!/bin/bash
# usage: measure.sh <tree>   (a `git archive <commit> | tar -x -C <tree>` with `bun install --frozen-lockfile`)
COUNT="$(cd "$(dirname "$0")" && pwd)/count.ts"; T="$(mktemp -d)"
cd "$1" || exit 1
echo "## ports"; bun "$COUNT" "$1"
echo "## domains"; ls apps/server/src/domains | tr '\n' ' '; echo; ls apps/server/src/domains | wc -l
echo "## loops dir"; ls apps/server/src/domains/loops 2>/dev/null | wc -l
echo "## main.ts lines"; wc -l < apps/server/src/main.ts
echo "## LoopSpec literals in main.ts (name: lines)"; rg -c "^\s+name: '" apps/server/src/main.ts
echo "## FACTORY_ names in non-doc code"; rg -o --no-filename 'FACTORY_[A-Z0-9_]*[A-Z0-9]' apps/*/src apps/*/scripts packages/*/src scripts Makefile -g '!*.test.ts' -g '!scripts/test/**' | sort -u > "$T/names"; wc -l < "$T/names"
echo "## FACTORY_ names read by server src"; rg -o --no-filename 'FACTORY_[A-Z0-9_]*[A-Z0-9]' apps/*/src packages/*/src | sort -u | wc -l
echo "## allow-listed"; bash -c 'source scripts/env-file.sh; printf "%s\n" $EF_ALLOWED' | grep -c FACTORY_
echo "## allow-listed, in no test and in at most 3 doc files"; n=0; for k in $(bash -c 'source scripts/env-file.sh; printf "%s\n" $EF_ALLOWED' | grep FACTORY_); do t=$(rg -lw "$k" apps/*/test tests scripts/test packages/*/test 2>/dev/null | wc -l); d=$(rg -lw "$k" -g '*.md' -g '!docs/archive/**' -g '!docs/research/**' . | wc -l); [ $t -eq 0 ] && [ $d -le 3 ] && n=$((n+1)); done; echo $n
echo "## tracked md bytes under docs/"; find docs -name '*.md' -type f -print0 | xargs -0 cat | wc -c
echo "## md bytes under docs/ outside docs/archive and docs/research"; find docs -name '*.md' -type f -not -path 'docs/archive/*' -not -path 'docs/research/*' -not -path '*/node_modules/*' -print0 | xargs -0 cat | wc -c
echo "## docs KB"; du -sk docs docs/evidence docs/archive 2>/dev/null
echo "## architecture.md bytes"; wc -c < docs/architecture.md
echo "## plan.yaml rows, adopted stubs, bytes"; grep -c '^  - key:' docs/plan.yaml; grep -c '^    issue:' docs/plan.yaml; wc -c < docs/plan.yaml
echo "## importer lines"; cat apps/server/scripts/import/*.ts apps/server/scripts/import-legacy.ts apps/server/test/import/*.ts scripts/import.sh 2>/dev/null | wc -l
echo "## shadow words in src"; rg -i -c 'admission_shadow|shadowDecision|FACTORY_LOAD_RULE|FACTORY_SLOT_AIM' apps/*/src packages/*/src | awk -F: '{s+=$2} END {print s+0}'
echo "## KPIs"; rg -c "^  [a-z0-9_]+: \{$" packages/contract/src/kpi-catalog.ts
echo "## STANDING_ORDERS bytes"; bun -e "const m = await import('$1/apps/server/src/domains/leads/brief.ts'); console.log(Buffer.byteLength(m.STANDING_ORDERS))"
echo "## assertions on STANDING_ORDERS"; rg -c 'expect\(STANDING_ORDERS\)(\.not)?\.(toContain|toMatch)' apps/server/test/leads/domain.test.ts
echo "## TS lines (src, test)"; find apps packages scripts tests -name '*.ts' -o -name '*.tsx' | grep -v node_modules | grep -v '/dist/' > "$T/ts"; grep -vE '(/test/|^tests/|\.test\.|\.spec\.|/e2e/)' "$T/ts" | tr '\n' '\0' | xargs -0 cat | wc -l; grep -E '(/test/|^tests/|\.test\.|\.spec\.|/e2e/)' "$T/ts" | tr '\n' '\0' | xargs -0 cat | wc -l
echo "## migrations"; ls apps/server/migrations/*.sql | wc -l; rg -il 'drop (table|column)' apps/server/migrations | wc -l
```

</details>

<details>
<summary>count.ts (beside measure.sh)</summary>

```ts
import { Glob } from 'bun'
import { readFileSync } from 'node:fs'
const root = process.argv[2]
let ifaces: {file:string,name:string,methods:number}[] = []
for (const f of new Glob('apps/server/src/domains/*/ports.ts').scanSync(root)) {
  const src = readFileSync(root+'/'+f,'utf8').replace(/\/\*[\s\S]*?\*\//g,'').replace(/\/\/.*$/gm,'')
  for (const m of src.matchAll(/^export interface (\w+)[^{]*\{/gm)) {
    let i = m.index! + m[0].length, d = 1, par = 0, line = '', methods = 0
    const start = i
    while (d > 0 && i < src.length) { const c = src[i++]; if (c==='{') d++; else if (c==='}') d--; }
    const body = src.slice(start, i-1)
    let depth = 0
    for (const l of body.split('\n')) {
      if (depth === 0 && /^\s*(readonly\s+)?\w+\??\s*(<[^()]*>)?\s*(\(|:\s*(<[^()]*>)?\()/.test(l)) methods++
      for (const c of l) { if ('({['.includes(c)) depth++; else if (')}]'.includes(c)) depth-- }
    }
    ifaces.push({file:f,name:m[1]!,methods})
  }
}
const sorted=[...ifaces].sort((a,b)=>b.methods-a.methods)
console.log(JSON.stringify({interfaces:ifaces.length, withMethods: ifaces.filter(i=>i.methods>0).length, methods: ifaces.reduce((a,b)=>a+b.methods,0), oneMethod: ifaces.filter(i=>i.methods===1).length, top: sorted.slice(0,9).map(i=>i.name+':'+i.methods)}))
```

</details>
