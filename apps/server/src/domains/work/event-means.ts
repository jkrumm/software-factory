import type { EventKind } from './events.ts'

/**
 * What each event means, in the words of `docs/language.md`'s generated event table (`reference.ts`). A `Record` over
 * every kind with no default: an event added to `PAYLOADS` fails `tsc` until it has its line here.
 */
export const EVENT_MEANS: Record<EventKind, string> = {
  filed: 'Triage made it an Issue; it begins `settling`',
  settled:
    "Triage and the chain are done; it may be queued. Carries the refined Kind when triage corrected an owner's or agent's request, and the size triage judged (`small`, `medium`, `large`)",
  admitted: 'Capacity lets a lead start: the next attempt',
  lead_started:
    "The attempt's lead runs in its terminal, on the seat it records (tier, effort, the role row: `lead`, `light`, or the filed seat's, and the program when it is not Claude Code)",
  moved_host:
    'The attempt ends so its work goes on elsewhere (`drain`, `host_lost`, `to_mini`, `account`): the Issue queues again with no restart counted (a drain of a waiting Issue keeps its wait and queues when the wait ends; a `wall`, `unreported` or `blocked` wait queues at once), and `to_mini` or a third lost host pins it to the mini',
  lead_gone:
    "The attempt's lead was refused at its start (any other failed start is tried again, uncapped) or ended; twice a new attempt, the third time a stall, which the steward requeues at once with a note, else once, an hour after it stalled; after three new starts in all only a note starts another, and one signal is filed for the cause",
  seated:
    'The owner set the seat (tier and effort, or a role of the table, resolved now) the next lead starts on; taken while the Issue is `settling` or `queued`, refused once a lead has started, and a seat that asks to move up is refused once the Issue was moved up; it ends the strong row a move-up named',
  named:
    "The short name pages show (`short`) was set or changed (`issue name`, a plan row's `name:`); no lead hears it and no state moves; a closed Issue refuses it",
  noted:
    'An amend or a note is recorded and typed to the lead; while it waits, when the wait ends. A note that asks nothing of a lead at work is typed to no working or watching lead: that every alert, or only some, is up again (`recovered`, `partial`), or a `silent` one, such as the red default branch, whose fix `factory land` names when its merge guard refuses. A lead is never typed its own note, except a `session note` to its own session, which asks for typing',
  amended:
    'What the Issue was filed with changed (`issue amend`): the whole facts and the free text as they stand, each changed key with its new text, the reason and the filer; the earlier text stays in the log. A brief built afterwards quotes the latest only; a working or watching lead hears the changed keys as a note, a waiting one when the wait ends. The state does not move; one that changes nothing is ignored, a closed Issue refuses it. `steward` is the one key a caller inside the server writes (`amendStewardKey`), shown apart; a filer may only remove it',
  ask_refused:
    "Iris refused to put an owner Decision or gate to the owner as a question (`checkpoint`, `kind`, `reason`): recorded once per refused ask, so the Issue's timeline names it; no state moves and no lead is told. A refused review ask is not recorded here: it goes by ntfy",
  asked:
    "A Decision is raised and the Issue waits for its answer; during a review wait the lead's ask is added to that wait (same `since`, same `told`)",
  answered:
    "A Decision got its answer; one raised during a review wait leaves the wait's list, and the wait ends with the last item. Stored answers from before the steward stopped asking may carry a time under the key `hold`",
  submitted: 'A Concept or Spec is handed over for review',
  verdict_given:
    "The owner's Verdict on it; with Decisions still open the wait goes on until the last answer, and the lead hears verdict and answers in one note. The factory sends it for a Concept or Spec nobody answered in 24 hours, flagged Issue or not (the lead goes on with its defaults) and to withdraw a review its Issue moved past; his delegate sends it for a Spec that is no owner gate, and relays the owner's word on everything else (actor `owner`, `relayedBy`)",
  errand_raised: "The lead needs the owner's hands, or a stall only a person's hands end",
  errand_done:
    "The owner did the Errand (or his delegate the orchestrator, a team member or the agent of a chat closed it on evidence: `confirmedBy`, never an approval Errand; a chat's agent also closes one as not needed on a message of the owner in its chat), or answered it instead of doing it (`answered`: his words, the step not done; the orchestrator may relay them), or something ended its wait without his hands: the screen turned it away (`turnedAway`: the reason; with `awaits` the Issue then waits on that pull request's review), or the desk pass found its check no longer needed (`resolved`). A lead may close an Errand its own Issue raised or joined as not needed, with a note: the Errand stores `closed_by: lead` and the event is sent as `factory`",
  errand_turned_back:
    'The owner, the orchestrator, a team member or the agent of a chat turned the Errand back: not done, and `note` says what to do instead; the lead hears it as its next turn, tries it itself and, where it cannot be done, returns it (`factory errand return`, which raises a new Errand that names this one)',
  paused:
    'The owner, or the agent of a chat, paused a started Issue: the `paused` wait, which only his word or the time he gave ends (an agent ends its own, or any on a later message of his); the steward and the lead leave it alone',
  deferred:
    "The factory moved a lead's wait off a superseded Issue to the one that replaces it (`replaced`), or: the lead waits until a time, until other Issues close, or until a release or pull request it names (`--gate`); the steward defers a working or watching Issue behind a queued Issue of its repo that waits for the claim it holds, and says why",
  stalled:
    "A machine cause stopped the work: `wall`, `unreported`, `blocked`; a lead's block may say it is out of its depth (`depth`)",
  moved_up:
    "A light lead, or a lead on a lead-row seat filed with `moveUp`, struggled (a second stall, a block out of its depth, a second refused ship, an ordering slip not counted, a regression of its first watch): its attempt ends and the Issue queues again for a lead on the `lead` row, or, from the lead row, on the `strong` row (`to`) with the lead's handover (`handover`, or `ask` when the factory asks the leaving lead for it); one step each, never twice",
  handed_over:
    '`factory land` reached the merge window of a lead above the light row: its attempt ends and a session on the light row lands the Issue in the same worktree, once; `back`: that session could not land and gives it to the seat that built it',
  woken: 'A wait that needs no person ended; it names the wait',
  shipped:
    'The lead landed and deployed: the watch begins; where the project releases on a cadence (`release`), the Issue waits for the release that holds its commit',
  released: 'The live version holds the change of an Issue that waited for its release: the watch begins',
  watch_passed: 'Verify ended the watch green',
  regressed: 'The change broke something; the lead goes back to work twice, the third time it is a stall',
  reopened: 'A closed Issue opens again within 30 days',
  cancelled:
    "The owner's stop; or the filer's withdrawal (`issue withdraw`), sent by the factory with `by` naming the source",
  closed:
    'Ended without a watch: done or dropped by its lead, dropped by the steward from a stall, healed before a lead started, dropped before a lead started by the plan steward as a duplicate of another open Issue',
}
