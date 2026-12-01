# Checkpoints

A checkpoint is where the factory stops for a person. Each kind has a contract the code enforces. No model answers a Decision: it is the owner's, or it is the lead's to decide. A lead's Spec is its plan and stops no one; only an owner gate, a filed Spec, a revision after Changes and a Replan that changes the plan wait for the owner, and all but the gate go ahead on their defaults after 24 hours. An Errand is only for a person's hands. Screens (last section) decide what reaches the owner, and whatever reaches the owner and did not need to is counted as an avoidable touch.

![Checkpoint routes: a Decision goes to the owner and takes its default when no answer comes; a lead's Spec is its plan and builds at once, and only four kinds reach the owner, going ahead on their defaults after 24 hours; an Errand is turned back unless it needs hands, and a check can close it.](./diagrams/checkpoint-routes.svg)

## Decisions

A Decision is one question with its case, and the only way a lead asks the owner. The lead raises it with `factory issue ask`, and the form is refused unless every field is filled and every limit holds.

- **Why it is his.** A `class` (one of `spend`, `direction`, `irreversible`, `people`, `security`, `look`) and `whyYours`, one line of at most 140 characters. A `look` is a choice of taste on what he will see, with two built variants or a described pair. Any other word is refused.
- **Anything else is the lead's.** An ask with no class, or with `own_surface` or `owner_fact`, stores nothing and waits for nothing: it exits 0 with `{"decision": null, "yours": true, "say": "..."}`. The lead takes the option a revert undoes and writes `Decided: <choice>. Revert: <how>` into the pull request description. A fact that takes an act of his hands is an Errand. Stored Decisions of those two classes still read.
- **One question.** `question` is one sentence of at most 200 characters that ends in a question mark. Two to four `options`, each with a `label` (80), `leadsTo` (what gets built if it is chosen, 160), a `cost` (what changing it later costs, 160) and a `reversible` flag. `checked` is at most three lines of 160 characters, and `noAnswer.consequence` says what happens with no answer. An optional `artifact` names the Spec the question belongs to.
- **The exhibit.** One optional, typed figure shows the change where prose would narrate it: `before_after` (today and after, up to three lines each), `pictures` (one per option, from the linked Spec), `diagram` (one Mermaid figure of up to twelve nodes), `table` (the options against up to four criteria) or `numbers` (up to three figures with their units). Prose is not an exhibit.
- **Every violation at once.** A form that breaks a rule is refused with every violation named, and nothing is stored.
- **A recommendation is an option.** It must be the label of one of the options.
- **A default is reversible.** `noAnswer.default` names a reversible option and comes with `waitMinutes` (1 or more; over 1440, a day, is read as 1440). Both are given or neither is. When the wait runs out, the default is taken; a lead that already went on with it takes it sooner with `factory decision take-default <id> --attempt <n>`.
- **Waiting is not a choice.** A recommendation or default of "Keep waiting", "Wait for review", "Do nothing", "Hold", "Park until the release", "Drop it" or "Close and refile" is refused. A person's chore is an Errand, and an awaited event is `issue defer`.
- **Straight to him.** With a default, a Decision is listed in Needs you at once, pages no one and takes the default when its wait runs out. With none it pages him and waits. The Decision records who settled it: `default`, `owner`, or `orchestrator` when it answers for the owner. (Stored rows may also say `judge`, from when a model answered first, or `policy`, a step gone before 2026-11-20; `project.yaml`'s `policy:` key is accepted and dropped.)

<!-- snippet: apps/server/src/domains/checkpoints/decision.ts NO_OP_LABELS -->
```ts
const NO_OP_LABELS: readonly RegExp[] = [
  /^(?:keep|continue|stay|remain|just|simply)\b.{0,12}\b(?:waiting|wait|blocked|paused|parked)\b/i,
  /^(?:wait(?:ing)?|do(?:ing)? nothing|no[- ]?op|no action|nothing|hold|leave (?:it )?(?:as is|open|alone))\b[^,;:]{0,30}$/i,
  /^park(?:ed)?(?: it| this| the issue)?(?: (?:until|till)\b[^,;:]*)?$/i,
  /^(?:close(?: (?:it|this|the issue))? as dropped(?: and (?:re-?file|file again|refile)(?: (?:it|this|the issue))?)?|close(?: (?:it|this|the issue))? and (?:re-?file|file again|refile)(?: (?:it|this|the issue))?|drop (?:it|this|the issue))$/i,
]
```

A label that goes on to a plan ("Wait for Issue 12 to land, then ship") does not match, so a real option can still say wait.

`factory issue show issue_1413`, 2026-11-17, trimmed: a default taken because no one answered.

```json
{
  "question": "Drop the factory_legacy schema and the pre-cutover dump now that the way back is gone?",
  "options": [ "Delete the dump now, drop factory_legacy on 2026-12-15", "Drop both now", "Keep both" ],
  "recommendation": "Delete the dump now, drop factory_legacy on 2026-12-15",
  "default": "Keep both",
  "askedAt": "2026-11-15T11:19:30.783Z",
  "answeredAt": "2026-11-16T11:19:40.294Z",
  "settledBy": "default"
}
```

The wait was 24 hours. The default is not the recommendation: the lead recommended the cleanup and named the reversible option as the fallback.

**Example files:**

- [`decision.ts` L236-L341](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/checkpoints/decision.ts#L236-L341): `readDecisionForm`, every required field and the reversible default.
- [`decision.ts` L359-L380](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/checkpoints/decision.ts#L359-L380): the labels that are no choice, and the refusal that points to an Errand.
- [`decision.ts` L382-L387](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/checkpoints/decision.ts#L382-L387): `defaultDue`, when the default is due.
- [`decision.ts` L224-L234](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/checkpoints/decision.ts#L224-L234): `yoursSay`, the ask that is the lead's.
- [`decision.ts` L17-L26](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/checkpoints/decision.ts#L17-L26): `STEPS` and who may settle.

## Specs and artifacts

An artifact is what a lead hands to a person. A Concept waits for a verdict, a Report never waits, and a Decision is answered, not judged. A Spec is the lead's plan and does not wait either, with four exceptions below.

- **A lead's Spec is its plan.** It opens with Build and Decided and fits a page: at most 4000 characters of text outside `<details>` blocks, fenced code and images (an HTML Spec: its visible text outside details), which `artifact submit`, `artifact revise` and `issue new --spec` enforce with the count and two ways out (move detail into a details block, or file a Report and link it); the Console shows a details block closed and opens it on a click. The lead submits it and builds at once. `artifact submit` records it, pages no one, leaves the Issue working and says so in its answer (`next`), and `factory issue ship` counts it as the Spec a checkpoint owes. The owner may still comment or give a verdict at any time: each reaches the lead as a note. What in it is the owner's (product direction, an unseen look with real variants, spend, security policy, other people's data, a change that cannot be undone) the lead raises beside it as a Decision.
- **Four Specs wait for the owner, by rule.** An owner gate's; one its filer attached (`issue new --spec`); a revision after his verdict of Changes; and a Replan whose block changes a plan row or cancels an Issue. A Replan that does neither is answered as Looks good by rule and its lead applies it.
- **Verdicts.** Looks good (an optional note; the lead applies the note and every open comment), Changes, No longer applies. `with_notes` is still accepted and stored as `looks_good`.
- **His delegate may give a Spec's verdict for him.** The orchestrator (the owner's planning session) calls `factory artifact verdict` with its own token on a Spec that is no owner gate; a Concept, a Report and a gate stay his alone. It is recorded as `orchestrator`, shown as "By your delegate", and left out of the verdict KPI and the retro's taste. The lead hears who gave it. The owner reopens it by giving his own verdict on the same revision: that replaces the delegate's, and the lead hears one more note. Annotations stay his alone.
- **Annotations are anchored.** The owner comments on a quote of one revision, with the occurrence he selected and the text around it, so a sentence that stands three times is painted at the one he chose, and stays there when a later revision adds text above it. If the quote is gone from a later revision, the comment moves to "Unanchored". A comment can hang on a picture instead (a screenshot, a diagram), optionally at a spot on it: it follows the picture by its source, then its caption, so a revision that reorders the pictures keeps each comment on its own.
- **Every annotation is answered.** The lead replies `applied`, `deferred` or `declined`. A deferral names the Issue or signal it filed, and a decline gives its reason. A deferral or decline without that detail is refused.
- **A revision after Changes always reaches the owner.** The owner asked for it.
- **24 hours, then the defaults.** A Concept, or a Spec that waits and is no owner gate, with no verdict after 24 hours gets a verdict of Looks good from the factory, with a note. The lead goes on with the defaults it named, and the owner can still overrule them with a note. A Spec whose Issue closed or moved on is withdrawn instead. No second push is sent, because it would fall on the same hour as the default.

<!-- snippet: apps/server/src/app/checkpoints-reviews.ts lookAtReview -->
```ts
export function lookAtReview(input: { wait: ReviewWait; closed: boolean; waiting: boolean }): Look {
  const { wait, closed, waiting } = input
  if (closed || !waiting) {
    return {
      outcome: 'withdrawn',
      reason: closed ? 'the Issue is closed' : 'the Issue no longer waits for this review',
    }
  }
  return {
    outcome: 'defaulted',
    reason: `no verdict in ${SPEC_WAIT_HOURS} hours: the lead goes on with the defaults the ${wait.kind === 'spec' ? 'Spec' : 'Concept'} names`,
  }
}
```

issue_1797 is this guide. Its Spec went through the whole cycle on 2026-11-17 (`factory artifact show`, trimmed):

| At | Event |
|-|-|
| 03:34:55 | Revision 1 handed over |
| 07:20:57 | Verdict on revision 1: Changes, with four annotations |
| 07:24:38 | Revision 2 handed over, 3 minutes 41 seconds later |
| 07:24:47 | Spec path: passed to the owner by rule, "a revision the owner asked for with his verdict of changes" |
| 07:41:19 | Verdict on revision 2: Looks good, with three annotations |

Two of revision 1's annotations and the lead's replies:

> **Owner**, on "VitePress": Hmm not rather Astro with BasaltUI tokens or even MDX then or some proper guide framework etc.?
>
> **Reply, applied**: Basalt look adopted … So the default stays VitePress, a docs framework that does all three natively, and Starlight with the same tokens is open choice 1 with its cost.

> **Owner**, on "archify": Basalt UI should have a archify theme we probably want to create it
>
> **Reply, deferred**: Filed as [an Issue of repo-a] … The guide's five diagrams use it; the diagram step waits for [it], the chapters do not.

The other two were the address, applied, and Markdown that renders the same on GitHub, applied from the start instead of "eventually". Revision 2 drew three more: one declined, with the reason that a 404 on `<name>.github.io` means the organisation published no site and not that the name is free.

**Example files:**

- [`artifact.ts` L30-L36](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/checkpoints/artifact.ts#L30-L36): the verdicts, and which kinds wait for review.
- [`artifact.ts` L104-L128](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/checkpoints/artifact.ts#L104-L128): the three dispositions and the note a deferral or a decline cannot go without.
- [`checkpoints-reviews.ts` L23-L41](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/app/checkpoints-reviews.ts#L23-L41): what a Spec that waited its 24 hours becomes.

## Errands

An Errand is something only the owner's hands can do: a portal step, a device run, a 1Password prompt.

- **A stated need.** The lead raises it with `--need secret|hands|place`, and what it `tried` before asking. A call without either is refused.
- **Secret, hands, place.** `secret` is what only the owner has: the work account's 1Password, the built-in Private vault, a biometric or a password. A personal 1Password ref in a vault the mini serves is the mini's own: `secrets-run read` and `secrets-run put` reach it through its service account. `hands` is a device, a portal or a physical step. `place` must run on the owner's MacBook with no secret and out of the mini's reach: a MacBook command the mini can run over ssh is refused as the lead's own work, the factory's fixed MacBook verbs aside. A fourth, `approval`, is found by rule: the owner's yes, with the command run on the mini.
- **A check closes it.** An Errand may carry a shell command that exits 0 while it is still needed. The `errands` loop runs it every hour with no model. An exit of 1 to 125 closes the Errand as not needed, and a command that could not answer keeps it open.
- **Turned away.** An Errand that asks a person for what the host does for the lead never reaches the owner. A refusal at raise costs the lead one refused call, and one at the screen costs the Issue its wait. The rules look first, then the `factory-errand` workflow.
- **Never a review.** A request to approve one's own pull request is no Errand. The lead defers on the review instead.

<!-- snippet: apps/server/src/domains/errands/errand.ts refuseClasses -->
```ts
function refuseClasses(classes: readonly HostClass[], input: HostClassInput): string | null {
  const text = `${input.summary}\n${input.detail ?? ''}`.toLowerCase()
  const tried = input.tried.toLowerCase()
  for (const host of classes) {
    if (!host.names.test(text) || host.settledBy?.test(tried) || host.settled?.(input)) continue
    return `an Errand is for a person's hands, and ${host.name} is not: ${host.route}. Nothing was raised.`
  }
  return null
}
```

It turns away five classes: a door token or route, an install, a sudo step the lead can avoid, a Report that does not show in Needs you, and a secret in a personal vault the mini serves (`secrets-run read` fetches a missing ref and `secrets-run put` creates an item or field; the Errand is raised when `tried` quotes the refusal of secrets-run: the work account, a vault not served, the rate limit; a command that runs the full seal (`secrets-seed`, which asks the owner for a biometric, whatever host is named), a web-form word beside no 1Password word, and the work account, a biometric or a passphrase in the text also keep it his). The field-on-item wording is read by rule, so a form in a product the rule does not know can be turned away: quote what you tried under `tried`. The Report class is a defect of the factory, not a person's hands, and the route it names is a signal.

issue_1714 closed that gap by rule. It was filed on 2026-11-16 at 20:42 as "An Errand that needs neither a secret nor the owner's hands never reaches him: run it by rule or refuse it". It closed done at 23:55 (`feat(errands): decide an Errand by rule before it reaches the owner`).

**Example files:**

- [`errand.ts` L37-L78](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/errands/errand.ts#L37-L78): `readErrand`, the need and `tried` it requires.
- [`errand.ts` L92-L137](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/errands/errand.ts#L92-L137): the classes of work the host does, and the refusal.
- [`need.ts` L3-L14](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/errands/need.ts#L3-L14): the four needs and where each shows.

## Screens

A screen is the check a checkpoint passes before it reaches the owner. Rules go first, and a workflow takes what they cannot decide.

- **A Spec has no screen, only rules.** On 2026-11-14 the owner said most Specs reaching the owner could have been decided by their lead, and a workflow was put in front of him. In the week to 2026-11-21 it passed 76 of the 98 Specs it judged, one call on the cheapest seat with no tools and without the Issue's facts; the owner set his one-click mark on 6 of the 88 that reached him. Both left: no workflow reads a Spec, the lead, who has read the code, decides, and a Spec is its plan (`specPathOf`).
- **Rules.** A revision after a verdict of Changes, an owner gate's Spec, a Spec its filer attached and a Replan that changes a plan row or cancels an Issue pass to the owner. A Replan that changes no plan row and cancels nothing is answered as Looks good with its reason. Everything else is the lead's plan: recorded by rule when it is handed over, so it never waits.
- **Fail toward the owner.** A Spec whose content cannot be read passes to the owner after its last try.
- **The quarantined-signal screen.** The Judge looks at a quarantined signal, outside text the factory did not trust enough to turn into work, and decides it at the first look: it promotes it, joins it to the open Issue it duplicates as a note, or dismisses it with a reason. A failed call is retried with a backoff, with no end.
- **The Errand screen.** The rules and workflow under Errands.

<!-- snippet: apps/server/src/domains/checkpoints/spec-path.ts specPathOf -->
```ts
export function specPathOf(input: RuleInput): SpecPath {
  if (input.revision > 1 && input.earlier.includes('changes')) {
    return { path: 'owner', reason: 'a revision the owner asked for with his verdict of changes' }
  }
  if (input.origin.gate) {
    return { path: 'owner', reason: 'an owner gate: only the owner gives its verdict' }
  }
  if (input.origin.filedSpec) {
    return { path: 'owner', reason: 'its filer attached it with the Issue for the owner to review' }
  }
```

The first rule is the one that sent issue_1797's revision 2 to the owner in the table above. The cost of getting a screen wrong is counted. `factory read friction --format json`, 2026-11-17, the group `avoidable_touch` over 7 days, trimmed. The first line carries today's label; its count was taken under the earlier rule (answers not marked worth asking):

```json
{ "key": "touch:decision_answered", "label": "Decisions the owner answered with the recommendation and no note", "count": 5 }
{ "key": "touch:noted", "label": "Notes the owner sent to a lead", "count": 58 }
{ "key": "touch:woken", "label": "Waits the owner woke by hand", "count": 2 }
{ "key": "touch:cancelled", "label": "Issues the owner cancelled", "count": 11 }
{ "key": "touch:reopened", "label": "Issues the owner reopened", "count": 0 }
```

An avoidable touch is a touch the factory should have settled. A verdict on a Concept or a Spec, the first note of a filing and a done Errand are not counted.

**Example files:**

- [`spec-path.ts` L5-L8](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/checkpoints/spec-path.ts#L5-L8): where a Spec goes, by rule alone, and that no workflow reads it.
- [`spec-path.ts` L89-L138](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/domains/checkpoints/spec-path.ts#L89-L138): `specPathOf`, where a Spec goes: the owner, a settle by rule, or the lead's plan.
- [`checkpoints.ts` L660-L709](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/app/checkpoints.ts#L660-L709): `planRefused` and `recordedAsPlan`, how a lead's Spec is handed over without a wait.

**Read more:**

- [Checkpoints](https://github.com/jkrumm/software-factory/blob/master/docs/architecture.md#checkpoints) in `docs/architecture.md`.
- [Where the owner comes in](https://github.com/jkrumm/software-factory/blob/master/docs/language.md#L79-L112) in `docs/language.md`.

Next: [Loops](./loops.md)
