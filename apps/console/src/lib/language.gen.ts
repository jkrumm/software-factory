// Generated from docs/language.md by scripts/language.ts: do not edit (`bun run --cwd apps/console language`).
export const LANGUAGE = {
  account:
    "One Claude Code subscription the factory runs leads on. Whether it takes work, why not, when it opens again and the order of the open ones are packages/accounts' to decide (claude-account status, GET /v1/accounts); the factory adds only the leads running on it, and no count of them closes an account. A mode (normal, drain, reserve, paused) can be set on it for a time",
  act: "One thing the agent of a chat did: a write of its own, or a plan it landed. It stands under the message of the owner it follows, else as the agent's own idea",
  'active time':
    'How long a lead worked on this Issue, summed over its attempts. Time spent waiting on a person, a timer or another Issue is not in it. What to do: when elapsed time is far above active time, read History to see what it waited on',
  actor:
    "Who caused an event in the log: owner, orchestrator (his delegate), owner:hermes (Hermes, acting with the owner's rights: it sends the owner's events in the Sent by column of the events table, never a verdict or an Errand done, and its acts are counted as neither's; it calls with FACTORY_HERMES_TOKEN as the caller hermes), lead, factory, the loops steward, judge and plan-steward, and one actor per member of a team: team:queue-manager, team:basalt-maintainer, team:throughput-manager, team:production-analyst (the member's name in kebab case behind team:; the Production Analyst has no tab or token yet and only files, through the telemetry-review loop). A member has one actor for all its shifts, not one per shift. Which events each may send is the Sent by column below; a member sends filing, notes, amends, seats, a duplicate's cancel, an Errand turned back and one closed on evidence, and never a wake, a pause, an answer or a verdict. A member calls the API with a token derived from the owner's for its name (the caller member), on the collab rows of apps/server/src/api/policy.ts",
  amend: "Adding to an open Issue's scope or facts instead of filing a new one. The lead hears it as a note",
  annotation:
    'A comment anchored by a quote and a path on one revision. A later revision keeps it where the answer stated (--now), else where the quote, the words around it or its heading still stand (domains/checkpoints/place.ts); with none it stands at the end of the comments, his old words quoted',
  answer:
    "The owner's words to an Errand that was a question or met one (factory errand done <id> --outcome answered --note ..., the Console's Answer button; the orchestrator may relay them): the wait ends, the lead hears them and that the step was not done. Stored as not_needed with answered; the same need is not raised again for 48 hours",
  'answered at once':
    'A direction or irreversible question whose recommendation can be taken back is answered with it at the ask, unless the lead holds the work (--hold) or he decided it otherwise before: nothing waits, he has not chosen it, and he can change it',
  answerer:
    'Who answered a Decision: default or owner; or orchestrator, answering for the owner; or permission, a standing word of his. Stored rows may say judge, from when a model answered first. Stored as settled_by, a column name kept',
  artifact:
    "What a lead hands to a person. One model, four kinds: Concept, Spec, Decision, Report. An Issue owns it, or none does (a standalone Report, artifact new); links name the other Issues it concerns; it may belong to one collection (a named set with one lead page, pinned or not). Each revision keeps the session that wrote it, and it may name plans (artifact new --plan); a lead's Report without --issue is linked to its own Issue. On the Console's screens it is a document",
  ask: "The lead's verb that raises a Decision (factory issue ask)",
  'at work': 'Agents that build, check, review or land right now. In the lists of Issues it also counts what waits.',
  attempt: 'Lead number n of an Issue',
  'avoidable cost':
    "The open improvement that costs the factory most, in minutes of queue wait or MiB over the memory budget; without one, the standing tenants' memory against its budget. What to do: it is the next thing worth fixing; open the improvement's Issue",
  'avoidable touch':
    "A touch the factory should have handled: a Decision answered with the lead's recommendation and no note, an owner note, wake, cancel or reopen. Not the first note of a filing, a verdict on a Concept or Spec, or a done Errand",
  away: "The owner's one record of being away: from, until (at most 60 days after from), whom it lets reach him (reach: letter or none), what work repos do (workRepos: park or run) and which projects freeze (freeze, default software-factory) and, optionally, a cap on the metered API credit for the window (creditCapUsd). factory away set replaces it, factory away end marks its end, factory away get reads it with its state: scheduled before from, active between from and until, ended after until or the end mark, derived and never stored. Only the owner and the orchestrator set or end it; a lead reads it. The log keeps every set and end. signed holds the commands he signed with --sign, each matched exactly. While it is active the checkpoints hold their pages (an incident's still goes), a signed approval Errand runs by itself and no MacBook dialog is pushed; every other Decision, gate and Errand parks and is listed; the credit cap refuses calls to the metered API once spent",
  backoff:
    'The steward\'s "wait for it" about a stall: a timed wait instead of a wake, of one, six and then twelve hours per backoff of the attempt (kernel/backoff.ts). Past the three rungs, with the cause unchanged, nothing from a person and nothing but stalls from the lead, it is a drop',
  bench:
    "A step kept on the mini after a run off it was red where the mini was green. One non-default branch's red keeps that branch there for an hour; a second branch's of the same test within a day, a third branch's on that host within six hours with no green run there between them, or the default branch's, keeps every run there: an hour, doubling with each such repeat within a week up to seven days, halved by a green run off the mini (kernel/remote-bench.ts)",
  beyond:
    "The look past the ask a sitting takes, and where its answers are kept: gap, extension, cut, Later (a plan a sitting makes later: the product's later plans and initiatives), Declined",
  'binding reason':
    'The queue reason that kept Issues waiting for the most hours in the window, with how many Issues it held. What to do: it is the limit worth lifting; open the Issues it names and read their reason',
  'broken edge': 'A needs edge whose blocker closed without shipping',
  'cache read share':
    'The share of prompt tokens a lead read from the cache instead of fresh. What to do: higher is cheaper; a low share on a long attempt means the context was rebuilt, so look in History for a restart or a compaction',
  caller:
    'Who a request comes from, decided by its token alone: owner, orchestrator, hermes, agent, machine, signal, read or member. What each may do: docs/guide/running.md, Callers',
  cancelled:
    "Outcome: the owner's stop, or a filer's withdrawal of the Issue its own signal made before a lead took it",
  chain: 'The dependency graph of Issues and plan rows, across projects. What decides what can run at once',
  change:
    'One row of the change stream: a kind, ids and states, never words. Its cursor (<txid>.<seq>) resumes the stream without losing or doubling a change',
  'change (an answer)':
    "The owner's verb that puts another option in place of an answered Decision's (factory decision change <id> \"<option>\"), one taken for him or his own. The first answer stays stored; the last change holds. The option that holds already confirms it and tells nobody. An open Issue's lead hears it; a closed Issue's work is undone by an Issue the factory files",
  chat: 'What the owner and an agent say to each other about one undertaking, kept message by message for good (factory.thread_messages), so it outlives any session. It has a number (/chats/12; in code it is a thread: factory thread show 12), a home product or none, and names every product it touches. A product has many chats, a chat many sessions one after the other and any number of plans; a plan is in one chat at a time. Its home must be in FACTORY_THREADS; it may be for a work repo, where it files and steers but lands no plan',
  check:
    "The older form, with the opposite sense: a shell command a request carries that exits 0 while the request is still needed. It runs once at intake and the errands loop runs it every hour (30 s, no model): exit 1 to 125 closes the request as not_needed with the output, but only once the check has exited 0; until then that exit marks it broken. Anything that could not answer (missing command, timeout, signal) keeps it open with a note. A lead's Errand takes the same check, run by the desk pass. A bare reachability probe (ssh <host> true, ping -c 1 <host>, nc -z <host> <port>) is read the other way: it closes once it passes. The owner's plain done closes whatever the check says, and the note says where they disagree",
  checkpoint:
    'Where the factory stops for a person: a Decision, a review of a Concept or of a Spec that waits, an Errand. Never a merge',
  'ci not read':
    "What a watch's ci check says when it saw no CI: the read failed, or the commit had no run ten minutes after the merge (in a project with a batch block such a commit waits for its batch instead). It is a mark, not an answer: the watch still passes",
  claim:
    "A lead's place in its repo: leads: N (64 when the project states none: the host's fit is the limit, NL32) plus one for a fix. A lead in its watch keeps its claim (the host still counts its session) but holds no place of the repo (NL93). A wait that needs a person or a clock gives it back; the lead takes one again before it is told its wait is over",
  class:
    "The group a host process works for: lead, step, tenant, factory, system, owner, other, and unseen for the busy CPU no process holds (Memory by class in factory read throughput). The word's one sense in prose; a Decision's class is a field name only",
  'closed without you':
    'An Errand that ended with no action from the owner: its check, which had said it was needed before, found it no longer needed, a lead whose Issue raised or joined it closed it as not needed, it expired, a newer request replaced it, or the factory ran its MacBook command through a fixed verb. Nothing to do, and its title says which',
  'comment ask':
    "A Report filed with --comments-within <hours>: on Yours until the owner opens it (his read mark) or it is retired, and named in the morning letter. It holds nothing. Its author takes the Report's defaults only once he has opened it, or after the time the line shows",
  compacted: 'Session state: its context was just compacted, no turn since',
  concept:
    "A direction for a whole product, UX or architecture, before building. Three or four per project, ever. Its result goes into the project's DESIGN.md",
  cost: "Dollars the usage schema priced for an Issue's sessions, joined at read, never copied",
  'cpu busy':
    "The share of all the host's cores that were working (user plus system time), percent, from top. 100 % is every core fully used, the rest is idle. It says how much of the machine is in use, where Load says how many threads wanted it. What to do: near 100 % for many minutes while Issues wait on the host means the host is the limit; read Load next, and wait rather than start more",
  cycle: 'The time from an Issue filed to closed',
  decision:
    'One question with its case: a class (five reasons it reaches the owner: spend, direction, irreversible, people, security; a choice of taste on what he will see is the lead\'s), one line on why it is his, the question (one sentence ending in a question mark), two to four options each with what it leads to, what changing it costs and whether it is reversible, the recommendation, what was checked (three lines), what happens with no answer, one optional exhibit (before and after, pictures, a diagram, a table or numbers: the change shown, never prose) and the Spec it belongs to. No model stands between it and him: a direction or irreversible one whose recommendation can be taken back is answered at once (--hold waits), and else with a default a revert undoes it is listed, pages no one and takes the default after its wait (at most a day); with none it pages him and waits. An ask with no class, or with own_surface, owner_fact or look, is the lead\'s: nothing is stored, nothing waits, and the answer is "decide it yourself" (stored Decisions of those classes still read). Refused when it breaks a limit, every violation named at once; a second ask on the open one amends it. On the card: the question, why it is his, the exhibit, the options as buttons, then what was checked, the Spec and what waits behind the answer, closed. Raised while its Concept or Spec waits for review, it is about that artifact and waits together with the review. The screens say "why it is yours" for the class',
  'decision status': 'open, answered, or withdrawn (the Issue no longer waits for it: it closed or was cancelled)',
  defer:
    "The lead's verb for a wait it can name: until a time, until other Issues close (--after, each an after edge of the chain) and a release or pull request has passed (--gate, each a gate on the Issue; both are the dependency wait), or on the review of its pull request (--review, which is the external wait) (factory issue defer). An --until more than 24 hours ahead is taken as 24 hours (longer is dated work, a plan row's not_before; --dated with a --reason naming the event, for a filed Issue that waits on it, allows 30 days), and --reason says why, shown as the wait's words. The lead's own ship or close withdraws the dependency or review wait its defer set; a wait someone else set (the steward's defer, a screened Errand's review, a pause) stays. The event is deferred",
  delivery: 'What was typed into a lead: its brief, or a note. Keyed, so a replay types nothing twice',
  'desk pass':
    'The desk loop\'s one pass over every open Errand when the owner returns (a Console read after two hours or more away, the MacBook answering after it was unreachable, or his button "Push what waits to my MacBook"; each starts it at once, as does a MacBook command that reached him and was never pushed) and every six hours otherwise: an Errand whose Issue no longer waits for it is closed with that reason, each done-when or check runs (the resolved ones close and wake their lead), the rest are screened again, and the MacBook commands are pushed through ask-human.sh push, every pending one oldest first on a return and one while he is away. ask-human.sh ask shows its own dialog, so the pass leaves its request for the first 30 minutes (his button does not), and one whose command ran then is offered again no sooner than six hours after that run while he is away. A push that stays pending while the MacBook is locked or idle waits for the screen (Yours says "waits for the MacBook to be unlocked", or "to be in use"): each tick asks the gate\'s in-use verb, and the screen coming back counts as his return. Waiting, like a MacBook that does not answer, is never a failed run',
  dismiss:
    'A quarantined signal the owner, his orchestrator (recorded as orchestrator) or the Judge turns away, with a reason; it files nothing and stays on record as dismissed',
  'done when':
    "A shell command an Errand carries (--done-when, a lead's or a request's) that exits 0 when the step is done and 1 to 125 while it is not. It runs before anything is stored (8 s): done, no Errand is raised, nothing waits and the refusal is counted as already_done; no answer, the raise goes on. Later the first exit 0 closes the Errand. While he is at the desk the desk loop runs it each tick for at most 5 Errands on his list, the longest unchecked first; else it runs with the desk and errands passes. A command that is missing or killed is broken and the lead is told; a timeout or an unreached ssh only notes it. It decides over a check given beside it, and a steward's Errand keeps neither",
  'door route':
    "The registry that says which repo a monitor files in. The owner's estate, kept by the factory, not by git",
  dormant:
    'A lead whose Issue waits for a person, a timer or another Issue and whose claude the factory quiesced (ended); its attempt, worktree and session stay, and the wake revives the session. Not a stall: nothing is wrong',
  dropped: 'Outcome: given up with a reason, by its lead or, from a stall, by the steward',
  'end state':
    'How a shift ended, as the member records it with factory team log: acted, nothing, handed, needs-owner or failed, and one closing line',
  errand:
    "Something only the owner's hands can do: a portal step, a device run, a 1Password prompt. It reaches the owner only after the screen (rules, then factory-errand) passes it. Its card says what he needs before he stands up: minutes, why him, what if he leaves it, steps, done when",
  event:
    'A fact recorded on an Issue, stored with who sent it and what it did. State is derived from events, never the other way',
  filed:
    "An Issue that came into being: the owner's request, an agent's, or a signal triage turned into one. Work counts them once each and names where they came from",
  finder:
    'A kind of finding a loop files Issues for: the loop plus the finding\'s first key segment (a probe, a kind of judgment, a self-watch condition, the subject of a retro finding; the plan-tidy finding, which comes back by design, is its whole key and is never gated; stored as loop_findings.class). Mostly dropped, cancelled or flat (the figure did not move 10 %) Issues mute it for 14 days; a finder with no closed Issue, or one just unmuted, is on probation, one Issue at a time; two Issues for one key in one repo within a week hold that subject (GET /v1/finders). The host conditions, which ignore dropped and cancelled Issues for both, are in docs/loops.md "Finders"',
  'first verification pass':
    "A first watch (the window after an Issue's first ship) that ended passed, not regressed, with CI read. The share of those is a KPI; a pass with CI unread is counted apart",
  'fix commit':
    "A commit on a project's default branch whose subject is a conventional fix, stored by the fix-causes loop and blamed for what it repaired (docs/loops.md, fix-causes)",
  'fix-follow':
    "A shipped Issue whose code lines another Issue's fix or revert commit changed: three lines or more that are 30 % of the fix, found by blame (factory read fix-follow). The share of shipped Issues followed within 72 hours is a KPI. The same read says for each shipped Issue an alert filed whether its fault came back by day 3 and day 7 after the close",
  flow: 'The read model of Issues by state over time (GET /v1/flow), read by Work and the projects; Chain is its graph',
  friction: 'Any counted waste: an avoidable touch, a refusal, an undelivered note',
  gate: 'A wait outside the chain: a date, a release, a pull request or the owner. A gate on the owner holds an Issue on one question: a plan row states its answers, what each does and the default with the date the factory takes it for the owner; factory gate answer ends it, and without a default nothing else does. Not the owner gate checkpoint, where the lead owes a Spec',
  gone: 'Session state: its session ended or its terminal is gone',
  guard: 'A machine check a lead cannot talk past (the deploy lock, a ship refusal). Evidence is what a guard reads',
  handover:
    "What a lead that is moved up from the lead row leaves its successor, in its brief: what the Issue needs, what was tried, what failed and why, the state of the branch, what it would do next. An out-of-depth block's --reason is it; for any other sign the leaving lead is asked once and writes it as its last message; a lead that is gone or does not answer leaves its last words. A lead above the light row leaves one too when factory land hands its landing to a light session",
  healed: 'Outcome: an incident that went away before a lead started',
  horizon: 'Days of planned supply per product',
  idea: "An Idea: line or a member's finding outside an upkeep plan, read by the next sitting",
  idle: 'Session state: its last turn ended',
  incident:
    "One root cause seen through many signals: the VPS is down, so HyperDX and Kuma all fire. Triage groups them under one Issue. Only a monitor or the owner makes an Issue an incident: issue new --source alert is an incident under the owner's token and a bug from the orchestrator, and a signal of agent trust is never one",
  initiative:
    'The ordered list of plans toward one outcome, in git beside the plans (docs/roadmap/<slug>.md in its home repo); its plans may span products. A screen, the letter and read plan-roadmap --format plain show it as one line, a group, standing for its plans (the file: docs/plan.md "An initiative")',
  intake:
    'The second group of the needs read: quarantined signals and long waits, with a count of its own (counts.intake). A quarantined signal of it is a matter of Yours; a long wait is nothing he can act on',
  issue: "One unit of work: one repo, one branch, one ship. Warp's work item",
  'issues closed':
    'How many Issues closed in the window, whatever the outcome (dropped and cancelled ones too, which the cycle KPI does not time), with the mean per UTC day. What to do: a fall while Issues are Queued means something holds them; read Binding reason next.',
  judge:
    'The agw workflow that decides a quarantined signal at its first look (Screen). No model answers a Decision: stored answers of judge are from when one did',
  'just talk':
    'A chat about no product; he may have as many as he likes. Its agent starts in his notes and files or changes something only when he says so there; what it files gives the chat no product and no work. No news of plans or Issues comes into it and it is never asked to close. He may pin, rename, move, join or end it as any chat. /chats/talk is the page of them all; the one that once was the only talk stands first there',
  kind: "What an Issue is: feature, bug, chore, docs, incident. Intake files an owner's or agent's request as feature; triage may refine it when it settles the Issue. A failing check of a project's default branch is an incident, never a bug",
  'landed, waits for its release':
    'What an Issue reads between its merge and the release that makes it live, in such a project: the release wait. Its lead is done; the Watch starts when the live version holds the change, and a red release wakes the lead',
  lane: 'A resource inside a repo (apple) that an Issue or plan row names; lanes: {apple: 1} in the repo\'s project.yaml caps how many leads of the lane run at once, within leads. An undeclared lane is unlimited (docs/project.md "Lanes")',
  lasts: 'How long the filed work keeps the agents busy at the recent pace.',
  later:
    'A plan whose plan.md has a later: block. factory plan shelve writes the block and factory plan promote removes it, each in a plan-only commit. Its rows are not filed, it has no rank, and an Issue filed into it is held with the queue reason plan_later ("Later"). The block is its whole state: no owner event',
  lead: 'The session of a lead program that owns one attempt of one Issue: understand, build, review, ship, verify',
  'lent place':
    "A place beyond leads: given while no other project has something to start, only with factory queue lend on (off by default); it counts against no repo's places and its lead finishes",
  letter: 'The one daily text, built in code',
  'light seat':
    "The role table's light row, the cheap seat a lead starts on when the Issue is mechanical: every other hygiene finding, kind docs, a monitor with no route, and while the delivery tripwire is met, triage's small with no gate, migration, security word or new surface, and any Issue with no gate, neither an incident nor large, whose facts pass the light checklist. Neither route takes layout work on a screen, and the telemetry-lint finding is never light (NL101). The filer's seat always wins, and is moved up like a light lead's only when it says moveUp: true. A light lead that struggles is moved up: the next lead starts on the lead row (apps/server/src/domains/leads/light.ts)",
  line: "Stop the line: while a repo's incident is unsolved, only its fix is admitted. Only a monitor or the owner opens one. An incident a monitor opened lets the repo's other work start again once every alert of it is up, while its fix, lead and watch go on; a new down, or a reopening, stops the line again",
  load: "The number of threads that wanted a core, averaged over the last minute (the 1-minute load average). It is a count, not a percentage, and it is not CPU busy: on 12 cores load 4 is a third of the cores' worth of threads, load 12 is one thread for every core, and above that threads wait. It also counts threads waiting on the disk, so it can be high with the CPU quiet. Admission uses load because a storm of waiting processes (git, tests) starves everything on the host whatever the CPU percent says. What to do: above the load ceiling nothing new starts, so wait it out; read CPU busy to tell real work from threads stuck on the disk",
  'load ceiling':
    'The load above which no new lead is admitted, stored with every minute so the page reads the ceiling that was in force. Under the throughput rule it is 3 per core. What to do: minutes above it are minutes Queued Issues waited; a ceiling that is crossed every day is the next improvement to file',
  'long wait':
    'An Issue in a timed wait of an hour or more with other open Issues waiting behind it. It stands in the needs read, under intake, until the wait ends',
  loop: 'A named recurring job with a trigger, a budget and one way to act. Its judgment is an agw workflow with its own prompt, tools and skills',
  mark: "The owner's note on a running page, kept in his words with the element it points at, its page and its viewport: its own record (factory.marks), apart from a Report's annotations. It is a draft until he sends it, then sent, answered once a lead gives it a disposition with a note, and closed; an answer turned back makes it sent again. A Send of a product with chats puts them into a chat as one marks message. Its crops are two screenshots of its element, as sent and after its fix reached the default branch. A mark on the element of a mark closed in the last 14 days reopens that one. Not a read mark or a visit mark",
  matter:
    "One thing open with the owner: a Decision, a review, a gate, a question of a document or an Errand. In Yours, open Errands with the same need and thing are one matter that lists their ids, unless their commands differ. Two Errands that ask one thing are joined (factory errand join <id> <into>, the Queue Manager's or the orchestrator's): the first closes as superseded and its Issues wait on the second",
  member:
    "One standing role of a team (the Queue Manager, the Basalt maintainer, the Throughput Manager) with its own token and its own actor. Its acts are neither the owner's nor the orchestrator's: owner_acts does not count them, and the friction read shows them apart as the group team_act",
  'memory pressure':
    "The kernel's own verdict on memory: normal, warning or critical. It is the one memory figure that says the host is struggling now: a host can hold 90 % of its RAM at normal pressure. What to do: at warning or critical, read Memory by class in factory read throughput to see what holds the memory; new test slots are held back until it is normal again",
  'memory used':
    "The RAM in use, in GB of the RAM installed, as Activity Monitor's Memory Used counts it: app memory plus wired plus compressed. Cached files are not in it, so a high figure is real use, not a full cache. GB here is 1024 x 1024 x 1024 bytes. What to do: nothing at normal pressure; read Memory pressure before acting on a high figure",
  mend: 'The verbs that repair a broken edge',
  'merge window':
    "One turn to land: a repo's pull requests land one at a time, so a lead waits for its turn, merges in it and gives it back. A turn that ends without a merge merged nothing, and the lead takes another",
  message:
    'One entry of a chat: a message, answer, question, news, marks or a comment on a document. Its author says by which way it came: owner (one of his devices through the Console, or his memo passed on by Hermes or sent by the Iris server), host (any other call to the API), thread (the agent), factory or probe; only owner is his word. A message to the agent is received, reading (taken) or answered, derived from its times; it has one answer',
  needs:
    'What waits on the owner right now: Reports that ask for his comments, open Decisions, artifacts awaiting a verdict, open gates on the owner and open Errands. counts.yours is the number of matters of read yours, as on every screen (the overview, the pin board and the glance too): Errands for one thing are one, what he put off is none, and open chat questions and quarantined signals count. Age takes none off. The read holds one more group beside them: intake',
  'not measured':
    'A KPI with no figure: nothing was counted in the window, fewer samples than the floor of three stand under a share or a duration, or the source is not there (the usage schema). It never reads as zero, and its card says which. A friction count is read against the window of the same length just before it',
  origin: 'Where it came from, in words a person uses: you, application, infrastructure, GitHub, feedback, factory',
  outcome:
    "How a closed Issue ended: done, dropped (given up with a reason, by its lead or, from a stall, by the steward), healed (an incident that went away before a lead started), cancelled (the owner's stop, or a filer's withdrawal of the Issue its own signal made before a lead took it)",
  overview:
    'The page the Console opens on (/): what holds the factory back, three counts, the load of the machines, one clock and what is yours (docs/design/overview.md)',
  owed: 'Working in a repo without a claim, because the wait that gave it up has ended. Owed Issues are served first, so a new lead never takes the place a resumed one waits for. Among themselves they are served by the earliest wait end, then the Issue number; an owed lead is held up only by those ahead of it in that order, never by itself or one behind it. An owed lead counts in the leads of the account it resumes on, and its account never refuses its resume. A refused note asks again every minute. One refused for 15 minutes, with a claim that would be granted to that lead for two of those minutes, is a steward stall; a herd waiting its turn and a place freed a moment ago are not',
  'owner act':
    "One thing the owner did that the KPI owner_acts counts: a Decision he answered, a verdict he gave, an Errand of an Issue he closed, a note, wake, cancel or reopen. The orchestrator's acts and a member's are not his. Counted per 100 Issues closed done or healed; its part needed_him is the share of those Issues with at least one act on them. What to do: off target, the friction loop names the largest kind of act",
  'owner gate':
    "An Issue filed with the checkpoint gate (or given it by a plan row that adds gate while no lead has started it), the one way a filer makes the owner read: its lead owes a Spec, that Spec waits, and only the owner's verdict ends the wait (his own, or relayed by the orchestrator on his word). No default after 24 hours, no settle by rule. A gate holds what needs its answer, and that is released by him alone. Only a filer sets it, never triage. It is the one checkpoint: spec is retired, read from old plan files and events and never evaluated",
  packet: 'The summary in code that a sitting or a shift starts from',
  page: "One message on the owner's line (ntfy). It carries a checkpoint, is never sent twice, and goes on until the checkpoint is answered. A Decision's lists its options (the default marked) and with two or three of them has a button each that answers it; an Errand's states its command and where it runs. From 23:00 to 07:00 (the host's local time) only a page of an incident Issue goes out; the rest go at 07:00",
  park: "The factory pauses an Issue at the end of a stop's budget, naming what releases it",
  pass: 'One run of a loop. A pass claims, commits, calls, records: a replayed pass acts on what the first stored',
  pause:
    'The owner\'s verb for a started Issue that is to wait: the paused wait, which only his word (factory issue note <id> --wake) or the time he gave (factory issue pause <id> --reason "..." [--until <iso>]) ends. The steward, the Judge and the lead leave it alone; the lead hears it once. A stall or a timer is replaced by it; a dependency, a review of its pull request or a person\'s wait is not, and an Issue no lead has started cannot be paused. Shown as Paused, on you, and not as a need. The event is paused',
  phase:
    'Where a plan stands, one word, derived on every read, the first that fits: Later (its plan.md has a later: block, or the owner paused it), Over (it has rows and each Issue closed), Proving (every open row is a measurement, with its date), Building (a row is in work or can start), Waiting (for you, another plan, a release, a pull request, a date or a held row). The now of read plan-roadmap; a screen says no other',
  place: 'One of the leads a repo may run at once: leads: in its project file, plus one for a fix; claim in code',
  'places override':
    "A product's places until a time the owner or the orchestrator names (factory queue places, at most 14 days), in place of its file's leads: and its places count, up or down; the clock ends it",
  plan: "A project's folder docs/plan/<plan>/: a plan.md (name, about, outcome) and a file a row; rows not yet filed are Planned (the format: docs/plan.md). A row may target another repo",
  'plan row':
    "One row of a project's plan: an Issue not yet filed, with its key, its facts and its edges. Shown as Planned while it waits to be filed",
  planned:
    'A plan row not yet filed as an Issue, in a plan that is not Later: due to be filed, after another Issue, or not before a date. A row of a later plan is Later, never Planned. Never an Issue, so never part of the three counts',
  probe:
    'A test signal a lead marks (probe: true) so it is stored dismissed and never held; its ack is dropped, detail probe',
  product: 'The name that groups plans and repos on the board',
  production:
    'What is wrong with the live app now: an open incident (a monitor or you reported it) or a regression (a shipped change that failed its watch), until its Issue is closed',
  program: 'The agent program a lead runs in its terminal. Claude Code and OpenCode are the two profiles',
  project:
    "A repo the factory knows, described by its project.yaml (every key: docs/project.md). signals: says which automatic sources it listens to; a work repo listens to the owner and to the lead of an Issue, who speaks for him. host: names the host its alerts sit on (a key of config/infra.json's hosts), so its Kuma and HyperDX alerts join that host's incident. doctor: make doctor is the project saying whether this host can run it: a read-only command of seconds that exits non-zero with one line per missing prerequisite and its fix; while it is red the project's Issues stay queued (kind doctor, with those lines; not the Issue self-watch filed to fix it) and hygiene skips its check probe",
  'project priority':
    "The owner's integer for a project, -1000 to 1000, default 0, set with factory queue prio <n> --project <name> and stored beside the project's queue state. Among queued Issues that may start, what factory queue next put first stands before every plan rank, then the owner's orders (filed by a chat's agent on a message of his, or through Hermes, and no plan step); then the effective plan rank decides first, the Issue's own prio next and the project's priority after it: of equal rank and Issue prio, the Issues of the higher project start first. A fix of a stopped line, a handed-over landing and an owed lead come before all of these, queue next included. factory queue order says when it decided a place",
  promote:
    "A quarantined signal becomes work: the owner's, his orchestrator's (recorded as orchestrator) or the Judge's call. A later plan becomes a plan with rows again: factory plan promote removes its later: block in a plan-only commit",
  proving:
    'Shipped and deployed: the watch is on, the factory runs Verify and the probes, and the Issue closes when they pass. Its own small count, in no other',
  pulse:
    "The Console's home screen until the Overview took /. Its plan lists stand on How fast (docs/design/fast.md), how long the work lasts on Products",
  'quarantined signal':
    "Outside text the factory did not trust enough to turn into work. The Judge decides it at the first look (Screen); the owner may promote or dismiss it first. One quarantined signal is not outside text: a monitor that stayed down with no route and no home repo to place it in: its card says what fired, and promoting it with a repo sets the monitor's route and files the alert there. The Judge does not dismiss it while the monitor is down: it tells the owner once, with an Errand that the monitor's up closes",
  'queue reason':
    'Why a queued Issue stays queued, in one plain sentence that names the cause and its numbers. Each kind, the word a screen shows for it and who ends it are in the table of queue reasons (docs/guide/reference/waits.md)',
  'queue state':
    "run (admission decides), drain (no new lead), for the whole queue or one project. The more restrictive of the two applies; a project's drain lets an incident (urgent) through, the whole queue's does not. A project's drain may be a pause (--paused, no end): the product starts nothing but security fixes (a dependency finding that names an advisory), incidents wait too, the finding loops file nothing else for it, and run ends it. The switch keeps who set it (the owner or the orchestrator), when, optionally, why, and, for a drain, the date it ends (--until, at most a year ahead). A drain with no end stays until somebody turns it; one whose end has passed holds nothing, and only that date its setter gave ends it, never an age",
  'queue wait':
    'The time from an Issue filed or reopened to admitted (a lead started); settling and the chain are part of it, the time up to a date it was filed to wait for is not',
  queued: 'Changes no agent has yet.',
  'quiet window':
    "One window the owner sets on the dev host (factory queue quiet --project <name> --at <time> --minutes <n>, --off clears it) to measure on an idle machine. From 30 minutes before the start no lead starts, no held note is told and no test slot on the mini is granted; a lead's turn that ends is not sent back or nudged, so it parks. It opens early once the host has read quiet for 2 minutes (no lead of another project in a turn, no mini test slot held by another, load under 6), and its minutes count from that opening; --at now opens at once. In the window the named project alone runs, one lead at a time (its oldest claim). Once the project has run a lead or step there and then none for 5 minutes, the window ends by itself; an idle session does not count, one waiting on its own background work does. The step of a landing's merge window goes on. It does not stop a turn or a process already running. A planning session proposes one as a Decision; only the owner or the orchestrator sets it",
  'quota used at reset':
    'The capacity-weighted mean of the weekly percent each account stood at when its weekly window reset, per week, from the reset ledger. What the accounts left unused shows as the rest',
  rank: "A plan's place on the slate",
  reaper: 'The loop that ends, by session key and worktree path, the processes a closed lead attempt left behind',
  referral: 'One member asking another, or planning, to act with a verb it owns (team refer, take, decline)',
  refusal: 'An Issue event the state machine refused, or a ship the guard refused. Counted as friction',
  regressed:
    'A shipped change that failed its watch: Verify or a probe found it broken after the ship. The lead goes back to work twice, the third time it is a stall',
  release:
    'One make deploy the factory runs itself, for a project whose project.yaml states deploy.cadence: the newest commit all tests passed on leaves when that time is over, or at once for an incident, a security fix, a change that had been taken back or factory deploy now <repo>. Each is stored with its reason (factory.releases). Without the key every lead deploys its own change, and there are none',
  'released together':
    'A plan whose plan.md says release: together: one full run and one release after its last row has landed, for at most 24 hours (docs/plan.md)',
  report: 'For information, never waits. A spike is a Report with a verdict',
  request:
    'An Errand no Issue raised (factory errand request, what ask-human.sh posts): no lead; it reaches the owner at once, except a request from ask-human, which passes the Errand screen first (one an agent can do is closed with the reason). It carries the command to run, where the hands must be (macbook, iphone, portal, any), a done when or a check, an expiry (7 days when it has neither), and a key that replaces an older open request with the same key',
  resource:
    'What the factory spends: the mini, a step host, the MacBook and the subscriptions. Available takes new work; Constrained takes less of it or makes it wait; Off takes none. A step is one test run a lead started',
  return:
    'Sends a handed-back or answered Errand to him again as the same matter (factory errand return <id> --tried "..." or --say "..."; he himself may return any closed one): a new Errand that names the old one, carries every field of it and the last six lines said on the way. Callers: the lead that raised or joined it, a request\'s asker (--key), a member, the orchestrator, he himself. Only a lead\'s return on a working Issue makes the Issue wait; no rule for a declined or repeated need applies',
  review:
    "The lead's own check of its change, once per ship range, standard or deep. Part of the lead's work, never a factory step",
  'review status':
    "Of a ship's review: covered, not_required, uncovered, unknown. Recorded with its reason, never a refusal",
  'review wait':
    "The external wait: the Issue's pull request waits on a required review by someone else (a lead's defer --review, or an Errand that asks the owner to approve or merge a pull request, which the screen turns away). The reviews loop reads it every 15 minutes through gh or glab and wakes the lead on an approval, a request for changes, a new review comment, a merge or a close, and ends at once with the owner's own note on the Issue (a pass of the loop catches one the table did not end: no reviewer need come), which the lead, or the next attempt when its session is gone, reads. It is never in Yours",
  revision: "One version of an artifact's content. A Decision has one; a Concept or Spec gains one with each revise",
  roadmap:
    "The read of each plan group's phase, steps and next row, one group per initiative (factory read plan-roadmap, GET /v1/plan-roadmap); the Console's Roadmap card shows it",
  room: 'A page behind the Overview that answers one question of its own; apps/console/src/lib/rooms.ts is the one place of their names',
  round: 'The nth ask of a workflow about one subject. A subject has a limited number of rounds',
  running:
    "At work's share a lead works on now: the Issue is in the working state. A lead standing in line for a test slot is still Running. The count is of Issues, not sessions: one Running Issue may have no session open for an instant between two sessions, and a Proving Issue's session is open without being counted here",
  runway:
    'How long the open work lasts at the pace the leads deliver, per project and in all; date and owner waits are not in it',
  screen:
    "The Judge looks at a quarantined signal (the screen loop, factory-screen; it first releases a lead's finding held for a work repo, which the lead speaks for the owner on) and decides it at the first look: it promotes it, joins it to the open Issue it duplicates as a note, or dismisses it with a reason (a leave answer is promoted with the recommendation as the lead's steer in a known project, else dismissed; a monitor still down with no route is not dismissed, the owner is told). A failed call is retried with a backoff, with no end",
  seat: "The tier, effort and role a lead runs on: the role table's row, or the one a filer or the owner set (factory issue seat, the event seated)",
  'session state':
    "What a lead's session is, derived from its hook events: starting (no hook yet), working (a turn is running), idle (its last turn ended), compacted (its context was just compacted, no turn since), walled (its account hit a limit), gone (its session ended or its terminal is gone)",
  'set by you':
    'What he told the factory to keep to, under the closed line "What you told it to keep to" at the foot of Yours: each standing word (with what it covers or, from a turned-back Errand, its matter and your note; since when, how often used and Remove, whose toast has Undo), each project whose queue switch is not run (with who set it and why, and Undo into its product\'s chat) and each Issue you paused, with since when; then each server setting written with an end, until that end. Shown, never counted and never paged',
  settle:
    "Triage and the chain finishing for an Issue: it leaves settling (the event settled, factory plan settle). The word's one sense",
  settling: 'State: triage is not done; shown as queued, cannot run here',
  'shadow project':
    'A project whose file is kept on the host (docs/project.md "A host-local file"), for a repo whose team does not use the factory. It is always a work project and hears only the owner and the lead of an Issue. An open project is the other kind',
  shelve:
    'Makes a plan Later, offline: factory plan shelve <project>/<plan> writes the later: block of its plan.md from --window, --when and --after, then runs the folder check and prints the commit. It is no slate verb',
  shift:
    "One run of a member: it starts, works the member's verbs under the member's actor and ends in an end state. Every shift of a member writes the same actor",
  ship: 'Land and deploy',
  'ship refused':
    "The guard's answer to a ship that does not hold; recorded, and counted as friction. A review never refuses a ship: it is recorded as evidence",
  shipped: 'Changes that closed as done or healed in this window.',
  'shipped this week':
    'How many Issues closed done in the last 7 days across all projects, against the 7 days before. What to do: a fall while Issues are Queued means something holds them; open Work and read what keeps Issues from starting',
  signal: 'Anything that arrives and may become work. Has a kind, an origin and a trust level',
  sitting: 'One planning session with the owner, run by the /plan skill: he decides before the work, not inside it',
  size: "Triage's judgment of how much work an Issue is: small, medium, large. Kept on the Issue when triage settles it; none for an Issue the rules settled",
  slate:
    "Every synced plan with its status (active, paused, closed) and one rank order across all repos, both the fold of the plan events the owner or the agent of a chat writes (factory plan rank, pause, resume, close; a pause on the owner's word is undone by him, or by the agent on a later message of his); a later plan (its plan.md has a later: block) stands on it unranked; a plan never ranked is last and unranked",
  spec: "The lead's plan, written before the code it governs: Build, then Decided, and it fits a page (at most 4000 characters outside details blocks, fenced code and images; submit refuses more, and a Build over eight lines). It does not wait and pages no one; the owner may comment at any time, and the lead hears it, or his verdict, as a note. Only an owner gate's waits for him. A Replan's is answered by the factory's looks_good and its reason (stored as the outcome settled) unless a row its block names under plan is a gate",
  stale: 'An item of the needs read that has waited more than 24 hours',
  'stale waits':
    'Issues held or waiting 72 hours with no act, or working that long with no live lead; parked ones left out',
  stall: "A wait with a machine cause, the steward's to end",
  'standing word':
    'What he answered "from now on" holds (factory permission list [project]; factory permission withdraw <id> takes it back and what was done stays; factory permission restore <id> undoes that for ten minutes). Of a Decision (factory decision answer <id> <answer> --from-now-on): scoped to the project and the class, offered to the next issue ask of both, which asks again with --under <id> (settled at once with the lead\'s recommendation, answerer permission, no wait, no page) or --under none. "Do it yourself" (factory errand turn-back <id> --note ... --self): scoped to the need (hands or place; a secret or approval takes none) and to the thing, --about words or match key; the next raise or request of both is answered with it, and --under <id> with what was tried reaches him. His own done on such a matter ends the word. A work project takes none',
  starting: 'Session state: no hook yet',
  state:
    'The stored name of where an Issue is, never a word a screen shows (screens show the words of "Where work stands" below): settling (triage is not done; shown as queued, cannot run here), queued (no lead has started it; shown as queued with its queue reason), working (a lead is running now; shown as at work), waiting (a lead started and the Issue waits on a named wait; shown as at work with the wait\'s reason), watching (shipped and deployed, the watch is on: the factory runs Verify and the probes, and the Issue closes when they pass; shown as proving), closed. Every count is of Issues, never sessions',
  'step host':
    'A second machine that takes a test step declared for it (remote: true on a step in project.yaml) or a step on trial that needs nothing only the mini has: the step runs there in a container and its output reads as on the mini. The Bench keeps a step off it after a run that differed',
  steward:
    'The supervisor loop over stalled Issues. Acts deterministically first (wake, re-check, requeue, deliver) and asks an agw workflow when a call needs judgment: wake, requeue, backoff, drop or an Errand, never a Decision',
  'strong seat':
    "The role table's strong row (opus, medium): where a lead-row seat filed with moveUp: true goes when its lead struggles, and the only seat above the lead row a plan names by role. An Issue starts above the lead row only with a stated reason (seat.why, one sentence of at most 300 characters): without it, any filer's seat there is stored as the lead row with moveUp",
  subscription:
    "One Claude Code subscription as the leads use it. A lane is the kind of work asking (interactive, bulk, other) and a place is the account's turn in that lane. Fill first spends it before the others, Hold for a model keeps it for that model and Pause gives it no new lead; each ends by itself",
  surface: 'Console, Herdr, Iris, Argo, ntfy',
  'swap used':
    "The part of the swap file the host has written memory out to, in GB of the swap's current size (macOS grows it on demand, so the size is not a limit). Swap stays full after its cause is gone, so a high figure alone is not a fault: swap that keeps growing is the alarm, and admission turns new leads away above 75 % of the RAM in swap or a fast rate of swapouts. What to do: if it keeps growing, read Memory by class in factory read throughput to find what writes memory out; a full but steady swap needs nothing",
  sweep:
    "The weekly pass that checks the project's default branch: build, dependencies, links, security advisories. What it finds is a finding and gets an Issue. A check that could not run is no finding. A finding's chip says how long it has stood, red over 7 days",
  switch:
    "The owner's setting of the queue or of one project: run, drain or pause (see Queue state). It keeps who set it and when",
  'take the default':
    "The lead's verb that answers its own open Decision with the default it named, once it went on with that option (factory decision take-default <id> --attempt <n>). Recorded as answered by default, the source saying the lead took it; the Decision no longer holds the Issue, so a ship is not refused for the rest of its wait (a review wait or another open Decision still holds it). A default, taken by the lead or by the wait running out, is no ruling by the owner: where the work files its own next round (a row that files its successor is spend), the lead asks again with no default and says what a round costs (NL54)",
  'taste pass':
    "The weekly retro's reading of the owner's verdict notes, comments and Decision answers in his own words: a judgment preference seen twice becomes a rule in the repo's AGENTS.md or DESIGN.md; a mechanical one becomes a check shown red once on its past case",
  'test slot':
    "A lease on the host's test capacity that factory slot run takes for a make check, test or e2e step; it waits while the host is busy and records what the step cost. A step whose own runs show it is short does not wait in line or for the load",
  'test slot wait':
    'How long a step waited for a test slot before it ran: the median over the window and its 90th percentile. What to do: a 90th percentile past 10 minutes with the load low means the base slots are too few; raise them in the settings in force.',
  'tokens out':
    "The tokens a lead's sessions wrote, from the usage data, summed over the attempts; the tokens read in and the cache are beneath it. What to do: a high figure on a small Issue is a lead that rewrote a lot; compare the attempts",
  touch: 'The owner acting on an Issue',
  triage:
    'Deciding what a signal becomes: a new Issue, an amendment to an open one, part of an incident, held, or dropped',
  'triage outcome':
    'What triage did with a signal: filed, amended, incident, held (quarantined, or a down waiting out its grace), dropped. Its detail says why: new, matched, replayed, repeat, joined, regression, healed, quiet, unrouted, quarantined, promoted; for a drop work_repo, no_project, not_listened, no_repo, probe, finder_held (the finder of a retro finding is muted, held or on probation), settled (the workflow found an Issue closed in the last day already covers a request; a cancelled Issue covers nothing, and no closed Issue covers a down alert)',
  'turn away':
    "An Errand the screen refuses because a token or CLI could do it: the Issue's errand wait ends and the lead hears the reason",
  'turn back':
    "The verb (the owner's, the orchestrator's, a member's or the agent of a chat's) that ends an Errand wait without doing it (factory errand turn-back <id> --note ..., the Console's Turn back button): the Errand closes turned_back and the lead hears the note as its next turn, with \"do it yourself\". With --self the note also holds from now on (Standing word)",
  turns:
    'How many times a lead was prompted and worked until it stopped: the brief, each note, each wake. What to do: many turns on a small Issue means the lead was steered a lot; read the notes in History',
  'upkeep plan': "A product's standing plan: a figure's bound, a weekly budget, no-gos",
  verdict:
    "The answer on an artifact: Looks good (with an optional note; the lead applies the note and every open comment), Changes, No longer applies. With notes is retired: the API and the CLI still accept with_notes, store it as looks_good, and a stored one reads as Looks good. Every verdict says who gave it (by): the owner; the factory for him (the default after 24 hours, a settle by rule, a withdrawal); or the orchestrator, his delegate, on a Spec that is no owner gate, which he reopens with his own verdict. The last two are never read as his. On an owner gate, a Concept or a Report the orchestrator records the owner's own, on his word (by: owner, relayedBy: orchestrator)",
  verified:
    'A shipped change whose watch passed: it is live and Verify and the probes found nothing broken. The Pulse counts these as shipped, one per Issue',
  verify:
    "The check that ends the watch: make verify, probes, and for an Issue an alert filed the alert check: red while one of its subjects is down (retried, then a regression; held instead, for two of its windows after the ship, where the down is from a window that began before the ship and no other check is red), held while every subject is up but has been for less than one alert window (the alert payload's own interval, else 5 minutes), green after one window up",
  visit:
    "The owner's run of visit marks (his touches of the Console) with no gap of 30 minutes. The visit mark starts the desk pass when he returns after two hours away",
  wait: 'A pause with a named exit',
  'wait cause':
    "Why something waits, as data: a kind from a closed list, the things it waits for by short name, until when, and who ends it (you or machine). The kinds are the words of the causes below (waits for a change, a date or you, paused by you for a pause or a later plan, a stopped line, agents at once, its test place is taken, on a reviewer) and room. The queue, read now, an Issue, at work, a chat's work and a waiting plan row all say it as waitCause, derived in read/wait-cause.ts (a plan row with no Issue yet: domains/planning/plan.ts and app/planning-row-states.ts); admission's own sentence shows in read queue --format plain --full",
  waiting: "State: a lead started and the Issue waits on a named wait; shown as at work with the wait's reason",
  'waits for its batch':
    "What a watch's ci check says of a landed commit that only a full run of many changes can prove: the watch stays open until the first such run that holds it is judged",
  walled: 'Session state: its account hit a limit',
  watch: 'The window after a ship (its length is the project.yaml key deploy.hold, a name kept)',
  watching:
    'State: shipped and deployed, the watch is on: the factory runs Verify and the probes, and the Issue closes when they pass; shown as proving',
  'window (account)': "An account's 5-hour or weekly reset",
  'window (plan)':
    "The month or span a later plan's later: block names (window, YYYY-MM or YYYY-MM..YYYY-MM): a target the owner sets for when to take the plan up. It is a line to act on, never a gate: no Issue waits on it",
  'window point': "A point of the five-hour Max window that an Issue's sessions used, per Issue",
  work: "The Console's one place for every Issue (/work): its List is every change in the order of its stations, with what cannot start yet beside it; Flow and Chain are its other views",
  'work repo':
    'A repo no project.yaml describes, or whose project.yaml says work: true. The read token never sees its words',
  working: 'State: a lead is running now; shown as at work',
  yours:
    "The owner's list as one read (factory read yours, GET /v1/yours), made from the needs read and the chats: what is his, in matters (errands, questions of chats and agents, words he was asked for, quarantined signals), by where he does it (here, macbook, hands), with the sentence every screen prints (\"Four things, about 8 minutes\"). Minutes are the Errand's own; a Decision or gate counts 1, an answered direction question he can still turn counts 1 and holds nothing, a document its words at 220 a minute (a chart view has no time). blindSince says the desk loop last worked more than 30 minutes ago while a matter has a check. A quarantined signal and a chat's unanswered question are matters and count. A matter he put off (factory matter later <id> --until <time> or --sign macbook; --now ends it) is out of the count and the minutes and stands in later with its time or its sign. It comes back by itself, nothing pages him about it meanwhile, a default due earlier still holds, and the lead hears it once",
} as const satisfies Record<string, string>
