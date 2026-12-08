# The Console's design

The brief every Console change is built and reviewed against. It exists because v0 met every functional acceptance and
still read as generated: the owner's review of 2026-11-09 found every screen built without care. The
words are `docs/language.md`'s; what the Console may do is `AGENTS.md` "The Console listener".

## What v0 got wrong, never again

- Built and reviewed at 1280×800. The owner works at **1800×1200**; the screens sat in a narrow column and wasted half of it.
- Nothing was a link: an Issue card did not open its Issue, a count did not open Flow, a project was a dropdown.
- Numbers as bare text where a chart says more (host load, KPIs against target), and popovers that were unformatted dumps.
- Domain words with no explanation (an Errand, Checking): a stranger, and the owner, could not tell what they meant.
- Generated-looking decoration: a coloured left bar on cards and blocks, boxes inside padded boxes, borders for depth.
- Interactions that were half there: a passage could not be selected to comment, an annotation could not be edited or
  deleted, the palette found commands but not Issues.
- The page went stale: Needs you stayed empty until a hard reload.

## Direction

Set here once, so no lead stops to ask for it.

- **Product.** The place where one developer sees what needs him, what his agents are doing, and how well his factory works.
- **Character.** Exact, watchful, unhurried.
- **World.** A plant's control room on a night shift: instrument panels, status lamps, the shift log.
- **Moments.** The Pulse's answers (live figures with their trend), the Chain graph, and the Targets KPIs against
  their targets. Colour lives there; the chrome stays graphite.
- **Signature.** The status lamp: a small dot lit only for something live (a working lead, an open stream, a host under
  load), steady, never pulsing.

## How a screen is built

With basalt-ui 3's design loop, the one procedure for the owner's UIs: the `/basalt-design` skill (with `/basalt-charts` for a chart and `/basalt-app` for the install), the `basalt-*` rules and the `basalt-design-reviewer` subagent, all placed by `basalt-ui init` in `.claude/` and listed in the managed block of `AGENTS.md`. The repo-level record (identity, series, reasoned deviations) is `DESIGN.md` at the repo root; this file is the Console's screen-by-screen brief, and where the two meet the root file wins on the shipped law and this one on the screens. The method applies as written: a concept per screen before code, `data-shot` anchors with their states, `make shot` each round into `apps/console/.shots/seeded` (emptied first): a seeded world and `basalt-ui shot <route> --base`, since `--dist` has no data, review by the reviewer subagent over the boards plus `basalt-ui shot detect`, at least three rounds, at most five before showing the owner. `basalt-ui lint` holds the Console's code and stylesheets: a waiver or a seam is a line of `.basalt/record.txt`, and what predates the laws (the Console's own components on Base UI and Tailwind, and the pages built from them) is counted per file and rule in `.basalt/baseline.json`, which only goes down. Two additions:

- **Score against references, not in a vacuum.** The reviewer sees the round's shots beside the owner's reference images
  and the previous round, ranks each screen against them, and is not told a target score.
- **The owner's taste wins** where it differs: StatCards carry a sparkline or bars and a footer (his reference 03);
  working screens use the full width at 1800×1200, which `shot` does not capture, so the Playwright screenshots stay.

## The target

| | |
|-|-|
| Primary viewport | 1800×1200, dark and light. 1280×800 must not break. Phone 390×844 |
| Width | Working screens (the Pulse, Work, the Issue page, an artifact) fill the content area. Only running prose caps at about 76ch, with side panels using the rest |
| Density | 13 px in rows and cards, 15 px titles, 4 px spacing scale; tabular figures for every number (set once on `body`); an uncounted value reads as a dash with its reason, never 0 or None |
| Depth | Surface steps (canvas, paper, panel) and one faint shadow scale, never borders for depth; hairlines only between rows |
| Type | Nunito Sans, JetBrains Mono for ids and times; headings semibold with tight tracking |
| Motion | Short, on state change only, honours reduced motion; numbers may roll when they change |

## The frame

The frame is basalt-ui 3's `AppShell` (`components/shell.tsx`), designed in the basalt-design order. **Question:** is the
factory flowing, does anything wait on me, and where do I go. **Surface:** every screen, desk, tablet and phone.
**Form:** a way (rail or section bar) that only shows the places, one line of flow in the header, filters that belong to
their page. **Parts:** `AppShell`, `PageBar` with `filterSlot`, `ConnectionIndicator`, `Facts`; window classes at 840 and
1200 px. **States and copy:** the flow line is the server's (`GET /v1/pulse`), says "Stale: the last reading is from
14:02" on an old reading and its pace alone on a phone ("At recent pace"), and holds its width with a skeleton while it
loads; the needs count is absent until it is known. No figure of the host or the accounts is in the frame: they are
Capacity's.

- **Rail** (one section, "Console", which also roots the breadcrumb; from 840 px; icons only from 840 to 1199, open from 1200, the choice kept per browser). The mark and
  "Factory" (on the open rail), the search row (the palette), then the seven places: Pulse, Needs you (its count), Work, Reading, Projects,
  Capacity, Targets. Under them, ruled off, the build: its age, the server's version and uptime (a button on the icon rail). The subscriptions have no row of their own: they
  are a part of Capacity.
- **Section bar** (below 840 px): Pulse, Needs you (its count), Work, Reading and More; More opens the rail with
  Projects, Capacity and Targets.
- **Header.** The page's name, then the flow line (a link to the Pulse), "N need you" (not on a phone, where the bar's
  badge says it) and the connection (Live, Polling, Reconnecting, Offline). Under it, only when true: a stuck update (two
  minutes, one button) and the age of the screen's own data once it is older than its poll interval.
- **Page bar.** Each page's filters, written to its address so a filtered view is a link: Needs you's kind and project,
  Work's column filters (its table's "+ Filter"), Reading's kind, project and "Show all", Targets' and Capacity's window.
  The shipped bar folds them: a lone control stays in the bar, several share a "Filters" button where the container is
  narrow (Reading's three at every width). An old address (`?days=30`, `?hours=168`) opens
  what it opened. A project or origin list is a select: its choices come from the data.
- **Everything that names a thing links to it.** An Issue title or an artifact anywhere opens it in the **peek**, a panel on
  the right of the page you are on (below); a modifier-click, "Open full page" in the panel, or a link on the Issue's own
  page opens the page; an item that waits on you opens its Needs you card there from the Pulse (`?peek=needs/<id>`); a project opens its page (`/projects/<name>`); an origin links out to its source (the GitHub issue, the alert).
- **The palette** reaches every navigation target: an Issue by title or by number (a number not in the loaded list still
  opens it), a project by name, an artifact, a collection and every screen. On an empty query it lists what was visited
  last (Recent), then the actions on the thing in view (This page: copy its link, copy the `factory` command that shows
  it, open it in Work, answer it when it waits on the owner, pin a collection), then the recently active Issues and
  the commands. It is basalt-ui's `CommandPalette`: each row has an icon, a muted reference and a kind column, and a
  command's keys stand in the reference column.
- **Keys** (`?` shows basalt's shortcut list: the commands of `lib/commands.ts` and the shell's own). `g` then a letter opens each screen
  (`o n c p a t i`); Mod+K the palette; `/` focuses the first filter of the page bar and searches where a page has
  none; Escape closes the peek or a popup first, then goes back from a page of one thing; `j` and `k` move through the
  rows a page marks (`data-keynav`) or a table's rows, Enter opens one (in Reading they open each item as they step); `[` and `]` step a chart's window shorter or longer (Targets,
  Capacity). A key that runs an action is a command; the row and window keys (`useHotkey` from
  `basalt-ui/shell`) are not in the list. None fires inside a text field.

## Buttons

One look per kind of action (the owner's ask of 2026-12-05: the same kind of button looked different from screen to
screen). The variant says what the action does, the size where it stands.

| Variant | What the button does |
|-|-|
| primary | Commits a form or an answer: Save, Add comment, Send answer, Done, Promote, Retry. One per form or set of answers: among several the recommended one (Looks good, Approve, the recommended option), the rest secondary. Also the one action a header or page waits for (Give your verdict, Push what waits) |
| ghost | Leaves, undoes or declines: Cancel, Keep, Discard, Dismiss, Not needed, Turn back, Back to normal, Fold all. Also a control set inside a title, a column head, a pane, a card or a list that writes no answer: a sort, Show more, Switch, a fold, Close, a pin, a comment's edit and delete icons, the given verdict |
| secondary | Any other: Copy, Update now, Columns, steering an account, an option that is not the recommended one, the comment button and count on a picture |
| danger | Destroys what the reader wrote, once confirmed (Delete a comment) |

A view switch (`aria-pressed`: Form and Raw file) is secondary when pressed and ghost when not. An answer picked before it is
sent (the verdict popover's words) is primary when picked and secondary when not: the picked one is the answer, as the
recommended option is.

| Size | Where |
|-|-|
| md (the default) | A page form (a side sheet's too) and a Needs-you answer (a card's body, the desk's) |
| sm | A card head, a table row, a comment thread, a popover, a header, toolbar or notice line, beside a block of code, a list's Show more |

Height and width are `size`'s and `shape`'s: no `className` sets them, except the `w-full` of `VerdictButton`, whose words
stack in one column. Words too long for one line are text with a button under them (a Decision's option and its
"Choose this"). A link that looks like a button takes `buttonVariants`. A form built with basalt's `FormFooter` names
its buttons as `FormAction` data, the commit as `primary`.

## Components

The Console's own, in `apps/console/src/components/kit/`, each with a clean props API on Basalt tokens so it can move to
basalt-ui later (NL4). Take a shipped part first (`basalt-ui parts`); a component stays here only where no part carries
its anatomy.

| Component | Anatomy |
|-|-|
| StatCard | basalt-ui's (`basalt-ui/cards`), fed by `kit/stat-card.tsx`. **Header**: an icon tile, a title, an ⓘ, a subtitle naming the comparison ("against the last 7 days"). **Body**: a large tabular figure, a delta pill (↗ +4, good or bad by `higherIsBetter` or the target) or a verdict (a dot and a word), one sub line that is cut when it does not fit, then a line or bars with three x labels (start, now, end). **Footer**: two key-value pairs. What a card cannot show (a longer sentence, what a figure means, why a value is a dash) is in its ⓘ. The whole card is the link when it has one |
| Lozenge | A state as basalt-ui's `Badge` (a tinted word chip); the tone comes from an explicit map, never from the words |
| KindBadge | The Issue's kind (feature, bug, incident, chore, docs) as basalt-ui's neutral `Badge` with its icon; `KindIcon` is the icon alone with the kind as its name and tooltip (cards and rows) |
| SeatBadge | The seat of an Issue's lead as two or three mono letters (tier H, S, O, then effort L, M, H, X, XX for max: `SH`) beside the Issue on Work's table, a project's Work tab, the Issue page's chain and a Needs card (Work's board shows the two letters as a chip and a Chain node writes them into its line, each for a started seat only); solid for the seat the current attempt started on, dashed and muted for the one it will start on; the words ("Haiku, high effort — lead role", "Will start on …") are its tooltip, never a model id; none when no seat is known |
| SinceRow | One thing that happened, as a compact line with no box: an icon tinted by its tone for what happened, the Issue number in mono, the title clamped to one line, the project, the age. It is a button, not a link: hovering or keyboard-focusing it opens a popover to its side (below on a phone, where a tap opens it) with the full title, what happened, the outcome and the links; Escape closes it |
| Peek | A right-side panel over the page it was opened from, up to 52 rem wide (the whole content area on a phone), on the `popover` surface step with the overlay shadow, never a border or a scrim. Its header is a mono tag ("Issue 12"), "Open full page" and a close button (tooltip "Close (Esc)"); the body scrolls on its own and holds the Issue's or the artifact's own view in its narrow form (the properties under the tabs; the comments under the document). Not modal: the page behind stays live, so another card swaps what the panel shows. Focus moves in on open and back to the link that opened it |
| Facts | basalt-ui's (`basalt-ui/page`). In an Issue's header and a Needs-you item: stacked, a small label above its value, as many columns as the list's own width holds. In the Issue's side properties: the label beside its value. A missing value reads "None", muted (`kit/or-none.tsx`), in the side properties and a Needs-you item; the header shows a dash for a missing size or seat |
| Section / Fold | A section is a heading, a rule and space, never a box; a Fold is basalt-ui's `ui/collapsible` with a full-width header button, a caret and a count, and a panel that neither clips nor animates |
| StepRail | One row per event or step: icon, words, a duration bar scaled to the longest, time on the right; a failure is red with its line |
| Meter | basalt-ui's (`basalt-ui/ui/meter`): graphite, warn from 75 %, bad from 90 % (`meterTone`); `MeterBar` is its bar alone |
| Sparkline | basalt-ui's (`basalt-ui/charts`): graphite, a dashed reference line or a banded range, a readout in its label row under the pointer and the arrow keys |
| MiniBars | The Console's: hand-drawn SVG on tokens, hover tooltip, no animation, a mark for a zero |
| InfoHint | A small ⓘ beside a domain word; its text is that word's definition generated from `docs/language.md`, never retyped |
| EmptyState, Skeleton | An empty state is basalt-ui's `EmptyState` (the owner's choice, 2026-12-03): the tray icon unless the screen names another, the title, one line of cause and at most one button. A skeleton is a quiet block at the final height of what it stands for (`components/skeletons.tsx` holds one per screen, built from the kit's `Skeleton`, basalt-ui's `ui/skeleton` at that height: a collapsed Needs-you card is 72 to 98 px, a StatCard 273, the trend chart 304 (it also holds the place while the chart code loads, as a 228 px one does for each of Capacity's host charts), an artifact in a Reading pane is one column, `components/reading/pane-skeleton.tsx`), so nothing jumps when the content arrives; the screen is `aria-busy` and named. It never reads "Loading" as text |

## The peek

The decision of Issue 664: a **side panel, not a modal**. A centred modal hides the page it was opened from and wants a
click out; the panel leaves the page (and the Chain graph) readable beside it, lets the next card swap the panel in one
click, and keeps the working screen where it was.

- **Address.** `?peek=issues/<n>` or `?peek=artifacts/<id>` on any page (`?peek=needs/<id>` for what waits on the owner,
  `?peek=plans/<projects>` for a board row's open plan rows on a tablet), with `peekTab` (the Issue's tab) and `peekRevision`
  (the artifact's). A reload or a shared link restores it. Navigating to another page drops it.
- **One handler.** A plain click on any link to `/issues/<n>` or `/artifacts/<id>` opens the peek (`components/peek/host.tsx`),
  so no screen wires it and a new link gets it free. Not intercepted: a modifier or middle click, a link with a `target`
  or `data-peek="off"`, a comparison (`compare=`), and every link on Reading, the Issue's or an artifact's own page (it is already the
  full view). The palette still goes to the page.
- **History.** Opening from a closed panel pushes one entry; swapping replaces it. Escape, the close button and the
  browser's back all close it, and Escape and the button step back the one entry, so the list is exactly as it was: the page
  underneath stays mounted, keeping its scroll and filters. Escape belongs to an open popover, the
  palette or a menu first, and in a field it only leaves the field.
- **Narrow form.** The views do not size to the viewport inside it: the Issue's properties stack under the tabs, the stat
  figures take two columns, the artifact's comments stack under its document.

## Rules

- The page never scrolls sideways, at any viewport. Shell's `main` clips the x axis; only a container made for it (a wide
  table, the chain's schedule, a project's tab bar) scrolls sideways, inside itself. Text that cannot break wraps anywhere.
- A meter is graphite; it takes the warn tone from 75 % and the bad tone from 90 % of its ceiling, and no series colour
  otherwise. Colour in the chrome is state only.
- No coloured left bar on a card, a block or a quote. No gradient, no glow, no emoji.
- Colour carries state only through the tone map; text is never in a series colour. Load the `dataviz` skill before any
  chart; every chart has a hover tooltip and a table or numbers beside it. Raw colours fail
  `apps/console/test/no-raw-colour.test.ts`.
- Every card and row is a link: pointer cursor, hover and focus states, the keyboard reaches it.
- Times are relative with the absolute time on hover (none on a time inside a signal's own words, as an EventList body is a
  string, nor on a Set by you row, whose RowList value is one). An origin is a word plus its source.
- Every domain word a stranger would not know (Errand, Decision, Judge, quarantined signal, Not started, Checking) carries an
  InfoHint.
- The page never goes stale: an event invalidates the queries, a reconnect refetches, a persisted snapshot never hides
  live data.
- **A new bundle never blocks a screen and never shows a banner.** The service worker updates in the background; the page
  loads the new bundle at the next navigation to another screen or when the tab is hidden, never after a stretch without
  input (a quiet tab is someone reading), never while something is typed, and at once only for a screen that has no data
  until it does. An update reload keeps the reading position (`lib/scroll-keep.ts`: the containers marked
  `data-scroll-restoration-id`, stored by address before the reload and put back once the data has rendered). A screen that cannot read an answer
  because the server is newer shows its skeleton, not words; only after 20 s without the new bundle does it say so. An answer
  that only adds a field is read as it is.
- **Every route renders its skeleton at once** (each of the seven places, an Issue, an artifact, an open card's
  body), and every link to an Issue or an artifact warms its data and its code on hover and focus (the route's loader, run by
  the router's intent preload; the Needs-you cards do the same for a review's artifact and a Decision), so opening it after a
  hover renders with no skeleton at all.
- Fast: routes split, lists over 100 items virtualised, the graph and chart code loaded only where used, interaction
  answers under 100 ms. A screen's first paint reads only what it shows: the 550 KB list of every Issue is the palette's alone
  (fetched when the page is idle, watched only while the palette is open), and Needs you reads the open Issues' cards for
  titles.

## The screens

Each screen of the navigation answers one question, shown under its title (`purpose` in `lib/screens.ts`;
`test/screens.test.ts` fails when this table and the code differ):

| Screen | The question it answers |
|-|-|
| Pulse | What is done, where does each product stand, and what is next for me? |
| Needs you | What wants my answer, my review or my hands? |
| Work | Which Issue needs a move, and what holds it? |
| Reading | What changed since you looked, and what is there to read? |
| Projects | Is each repo healthy, clean and set up, and what runs and ships in it? |
| Targets | Is the factory getting better against its targets, and where does it fall short? |
| Capacity | What holds the factory back, and what is left? |

- **Pulse** (home, `/`; `/flow` redirects here with its filters; screen plan `docs/design/pulse.md`): the headline
  sentence under the title, each part a link (the board, Needs you, Capacity); the Products board, one row per product
  with its health, plan strip, horizon, 7 days of ships and what holds it (`docs/design/board.md`); beside it three short
  lists, Next for you, To plan and Open for you (`docs/design/next-for-you.md`); under the board the footer band: Done
  since 07:00 yesterday and the Engine card (pace, limit, host, logins), the team's lines beside it later. From 1200 px
  a board row opens in place to its plan's open rows (kept in `?open=`; on a tablet the same click opens a peek) and a
  grid of planned ships by product and day stands last beside the board; the answers hold one 1800×1200 screen. From 840 to 1199 px (the tablet he keeps open) the board's rows take two lines (the wait, or the next row where nothing waits),
  Done sits under it, the lists run beside both and the Engine card is left out (the header's flow line keeps the pace);
  the page stays within 1.25 viewports at 1180×820. Below 840 px: the headline, Next for you and the board as names
  with health words. The page writes nothing and reads no marker. It has no page filters: an old `?show=`, `?state=`,
  `?project=` or `?origin=` link redirects to Work.
- **Needs you**: a "Since you were here" band on top, and under it one line of the owner's own load (the last 7 days: acts per 100 shipped Issues with the share that needed him, Errands per day, each beside its target; text, no cards, so the list stays near the top). Its head says since when, in words; each category that has something shows a
  figure, its label with an InfoHint, and one plain sentence of what happened and whether it wants anything from the owner;
  an empty category is absent, and what he may act on (Regressed, Incidents, Dropped) reads first. Its entries are SinceRows, never cards, and the detail lives in their popover. The inbox groups rows by kind and shows project, title and age: the title has the row's full width, and the project's chip leads the line under it, with the age and the seat. With nothing selected the list spans the page; a selected row keeps its URL and opens beside the list when there is room, or in a sheet on the phone. J and K move between rows; Enter opens the focused row. A Decision
  shows its options as cards: the recommendation marked with its reason, cost and consequence per option, free text last.
  An Errand says what it is. A quarantined signal shows where it came from, when, and a link to its source. Two views under the load line: Yours, and Back at desk (`mode=desk`), the open Errands grouped by where the hands must be.
- **Work** (`/work`; `/chain` redirects to its chain view): designed in the basalt-design order. **Question:** which Issue
  needs a move, and what holds it. The four tasks: find stuck work, explain the limit, judge whether to plan, pick what
  to change. **Surface:** on top, factory-wide, one `StatCell` per state (Running, Waiting, Ready,
  Held: each filters the list; the verdict is the stalled count for Waiting and the
  longest time in the state for the other three; the board leaves the cells out, its columns count), what holds the most of the Ready work
  back with its evidence (with no such limit, the Ready work counted by reason), the limit in Capacity's own words (`lib/capacity.ts`)
  and what the Pulse calls stuck (a stalled lead). Nothing of this is said of work that
  did not load, and with no Issue open the limit and stuck lines are left out; under it one set of Issues in three forms, picked by tabs (`as=`). **Form:** a table compares Issues, a board shows how many
  stand in each state, a chain shows who waits on whom. **Parts:** `useDataTable` (one table, its filters, search, sort
  and saved views in the `PageBar`), `Board` with static `KanbanCard`s (the factory moves an Issue, never a drag),
  `ChainView`. **Data:** a row is an open Issue (and what closed in the last day, once the state filter asks); state and
  reason are the Pulse's (`pulseStateOf`, `pulseReasonOf` in the contract), so its exceptions link here
  (`?state=ready&reason=tests`); the age is the time in the state, drawn as a bar against the longest listed. **States
  and copy:** the table holds its rows' height while loading; "No Issue is open. One shows here when it is filed."; a
  filtered empty offers Clear filters. On a phone the rows are list cards, the board shows one column with a switch and
  the chain is its nested list. The board names its seat codes beside the tabs, the chain over the graph. Below the regular
  width the chain's schedule is a list of the same cards.
  The chain view is basalt-ui's `ChainView` (the owner's choice over the 320 x 144 cards, Issue 4455):
  a node is the title, a line with an Issue's number, the project and a started seat's letters, and the state as a word; a blocked
  edge is solid warn, a done one dashed, and a legend names them. No local copy or restyle of the part: what a node lacks
  is basalt-ui's to add. It holds the Issues the list's filters keep and what an edge joins them to; plan rows stay only
  while nothing but the project filter narrows. **A chain of more than 60 nodes opens collapsed**
  (`lib/chain-collapse.ts`): every open Issue, the plan rows that may file now (20 per project), and the 6 newest closed
  Issues beside them are nodes; the rest of a project's plan is folded into **group nodes** with the count and the
  project, one group per after-depth (four and more share the last), plus one for the closed Issues past the budget. A
  group opens in place into its rows; "Fold all" closes them. Folds never show an internal id; the note over the graph
  says how many nodes are folded. Under it a schedule puts every row that waits on a date on a time axis from now, with a
  gridline and a label per tick from `chartLabels.axis` (a row past 120 days sits in "Later", after a break mark on the axis).
- **Reading** (`/reading`; `/artifacts` leads there): a split page (`SplitPage`). Left, one column of three lists: Changed since you looked (only what is addressed to the owner, `addressedToOwner`: a Report no Issue owns, or a collection holding one; the change in words, a Mark read button; an unmarked item counts only for 7 days after it was filed, and one opened in this visit stays, marked Read, until the reader leaves), Shelves (the pinned collections with what changed), and All by period (this week, last week, earlier; a collection stands for its pages). Lead evidence (a Report an Issue owns) is read on its Issue and listed here only with Show all. Right, the chosen artifact or collection at its own address (`/artifacts/<id>`, `/artifacts/collections/<id>`); with none chosen the first item, read without a mark. Opening one marks it read. `j` and `k` step the list and open each. Kind, project and "Show all" are the page bar's. Below the wide tier the list shows alone and a chosen item takes the page, with a way back. Nothing here waits for an answer: that is Needs you. Its page plan is `docs/design/reading.md`.
- **Projects**: one table on TanStack Table (`components/project/table.tsx`, the logic in `lib/project-table.ts`), one row per project in the owner's Herdr groups, busiest first, every figure from the one read `GET /v1/projects`. Each column answers one question with an in-cell visual and its figure right-aligned: Now (a `SegmentBar` of not started, in work and checking on a scale shared by the rows; Checking at half strength beside the part of its tone), Shipped 7 d (an hourly `Sparkline` and the count), Last ship, Cycle and Queue wait (medians with a trend arrow against the 7 days before, lower is good), Production (the lamp: bad for an open incident, warn for a regression in 7 days, accent while Checking, faint when quiet, with the age), Hygiene (probes clean of run, the oldest finding's age), Leads (running, of the project's own cap where it states one). Sort on every header, a name search and quick filters (Red, Hygiene gaps, Moving, Idle), Groups or Flat, Compact (26 px rows: 32 projects in six groups fit 1800x1200) or Comfortable, columns to hide; the choices but not the filter stay per browser. Sticky header and name column; a row is the Tab stop with the arrows, Enter and a click open the project, hover or focus previews its digest. Below 40 rem each row is a card with the same cells. A project's page reads top-down and fills the width. Its header holds the name, a switcher between projects (a popover that keeps the tab that is open; the rail has no project list) and the links to the Pulse, and to Work and Reading with `?project=`, then the tabs. The project's own address is the first screen, which at 1800×1200 answers four questions with no scrolling and tells nothing twice: is it healthy (a band of three lamps with one sentence each: production, the checks, the project's files), what moves now (In work, with how many run and the reasons of the rest, five rows), what is next (Not started with its largest reasons, five rows, and the plan rows no Issue is on yet) and what shipped (a StatCard with the hourly bars of 7 days, then the newest five as SinceRows). A list longer than five ends in a count that opens its tab. The rest is a tab with its own address and its own reads: Work (every open Issue, sortable), Plan (every row with state, reason and progress), Shipped (production, then the last 7 days by day), Hygiene (each probe with its last run, the newest pass's findings and how each ended, earlier passes in a Fold) and Setup (`project.yaml` as a form with each key's meaning from the schema's descriptions and the raw file behind a toggle, then the monitors the door routes to the project).
- **Capacity** (`/capacity`; `/throughput` and `/accounts` redirect; plan `docs/design/capacity.md`): the likely limit is the answer. First **Resources**, one list over the full width: a row per machine (the mini with its load against the ceiling, a step host with CPU and memory, the MacBook and an off host with its last contact, `GET /v1/machines`) and one for the subscriptions, each Available, Constrained or Off with what that means for the work in a few words (a row never wraps); why a resource is held back stands whole under the list. Then two cards, side by side where each keeps a readable width: the likely limit (`GET /v1/pulse`: its name, the ready Issues it holds and its figure over time: test slot wait, load, memory or running Issues; what is stuck in the footer, its evidence and the resources that are not the limit under the card) and the mini's CPU and memory together over the window. Then **Subscriptions**, the one table that steers: one row per account in the lane's order (week used, likely full as a range between the 24 h pace and the week's average, reset, routing; a failing login under its name), with Fill first and Pause on the row (the button of a mode set by hand reads "Back to normal"; Hold for a model and the other expiries are in the detail). A row opens its detail in a sheet the URL names (`?account=`): the forecast, the logins per machine, each limit and lane, the weekly percent at the last resets and the four intents. Under the table the quota used at reset over 7 days, and what the package says of a whole machine. Every verdict is the package's (`lib/accounts.ts`, `lib/capacity.ts` word them); a refusal shows the API's words under the buttons. Then the details, each a closed fold (`components/capacity/detail.tsx`): the host over time with its largest processes, the queue over time (`time-chart.tsx`: shipped, running, waiting or not started over 24 hours, 7 or 30 days, a window of its own, `?series=` and `?w.trend.window=`), the queue's reasons and where a lead's time goes, the cost (memory by class, tenants, projects; the scorecard; steps by host; the improvements ledger) and the capacity loop. The window (24 hours, 7 days, 14 days) is in the page bar and the header says where counting started (`config/throughput.json`). A detail draws nothing until opened.
- **Targets** (`/targets`; `/improve` redirects): ordered by what needs attention, not by topic. The KPIs of the catalogue in one band, "N of M targets met" beside the
  heading, off target first, then those with no target yet (the sub line says why), on target and not measured, all on one
  4-column lattice of StatCards; Friction, a ranked list (the top five with a bar, the count and the change
  against the window before, the rest folded); the finders table (figure, verdicts, cost); the muted finders; the seats and the reviewers.
  Capacity is not here: its cards and tables live on the Capacity page, and no table appears on both screens. Every KPI card's ⓘ holds one plain sentence of
  what it means and which way is good, then what is counted; a KPI with no figure says "Not measured" and why, never a zero. Each
  KPI card has its target as a dashed line and the distance to it, the last window against the one before.

**The pages of one thing**, reached from a place, the peek and the palette:

- **Issue**: a header (title, project, KindBadge, Lozenge, age, actions), the facts (basalt-ui's `Facts`), tabs for overview,
  activity (StepRail of the event log in words), evidence and checkpoints; a right panel with properties and the chain
  around it.
- **Artifact**: a header band (a link back to its Issue with the Issue's Lozenge and project, the title, kind, format,
  author and age, the revision selector, and for a Concept or Spec the verdict as one button whose popover holds the four
  words, each with a one-line consequence under it, and a note; once given it is a Lozenge). The panes follow the width of Reading's right pane, not the window's. Under the header, where that pane is 860 px or wider, panes in a row (`react-resizable-panels` through `basalt-ui/ui/resizable`): the document and Comments, with Contents between them from 1100 px, drag handles between them, sizes a browser remembers (`localStorage`, one layout for three panes and one for two), each folding to a 40 px rail (a button on the pane's header, or a drag below its minimum). Minimums: the document 420 px, Contents 176 px (a 12-character word fits unbroken), Comments 288 px (a readable comment line); defaults Contents 240 px, Comments 352 px. Without the Contents pane the contents are a collapsible bar under the header; a narrower pane, the phone and the peek stack the comments under the document. Contents entries never break inside a word, run two lines at most with the full title on hover, step in 16 px per level, and mark the section in view. The document is **centred** in its pane. A `<details><summary>` block in Markdown (the way a Spec keeps to a page) renders closed to its summary line and opens on a click (basalt's `Prose` draws it, as it draws the quote, the code and the table head); a comment on a passage inside it opens it. Reading: 18 px body at line height 1.65 and a measure near 76 characters (Markdown, and every HTML artifact through the Console's reading stylesheet in the frame, which wraps each table in a div that scrolls sideways so it holds the text column), and a header control for smaller (16 px), default and larger (20 px), kept per browser. An HTML artifact also follows the Console's theme (the page sends the resolved theme and its changes; one that declares no colour scheme gets a Basalt dark base in dark, nothing inverted, screenshots never recoloured), keeps every heading and running text in that one centred column, lets a picture wider than the column (a screenshot, a diagram) use the pane up to its own width, gives a `data-wide` table the same and any other `data-wide` block (a grid, a chart's container) the pane up to its own `max-width`, releasing a wrapper that holds only that one thing so it neither clips nor scrolls it, and opens a picture in a lightbox on a click (arrows, "n / N", Esc, natural size on a second click). The shared template and `public/frame/frame.js` state which rules the Console enforces; `data-measure` keeps a picture in the column.
  The panel is a surface step with one card per comment on the step below it: author (initial tile, name), a mono relative
  time, the quoted passage as a tinted chip, the words at 13 px, the heading path in mono 11 px without the document's own name.
  The revision shown's comments list first; earlier ones fold under "Previous revision (N)", each marked carried or resolved by
  revision. A write shows at once, marked Sending, and a failed one stays with its reason and a retry. A click on a highlight in
  the document opens its card in edit mode. A card is a button: it brings its passage into view and paints it stronger (a darker fill and an
  underline, so it is not only a step in tint), and its card takes the next surface step with a faint shadow, never a ring
  or a bar; edit (the owner's own) and delete show on the open card, on hover and on focus and work in place. A group heading
  shows only when more than one group exists. A general comment is the box at the panel's foot. Selecting a passage opens
  the comment box as a popover anchored under it (above when there is no room, following the passage through scroll), on
  basalt-ui's Popover, on a phone too (it keeps inside the screen). Escape or Cancel closes it; a press outside keeps it.
  It covers the text under the passage while open; the passage itself stays painted. Revisions side by side stay.
  The shared templates follow these rules.

**Old addresses** redirect with their filters (`tests/e2e/shell.e2e.ts` holds where each leads; `work.e2e.ts`, `capacity.e2e.ts` and `reading.e2e.ts` that the filters come along):

| Old address | Leads to |
|-|-|
| `/flow` | `/` |
| `/?show=`, `?state=`, `?project=`, `?origin=` | `/work` |
| `/chain` | `/work?as=chain` |
| `/artifacts` | `/reading` |
| `/checkpoints/<key>` | `/needs-you?item=<key>` |
| `/accounts`, `/throughput` | `/capacity` |
| `/improve` | `/targets` |
| `/kit` | `/` |

## Copy

The words a person reads are part of the screen, built with its layout. They follow the owner's voice guide (`brain/voice.md`,
"UI and product surfaces") and `docs/language.md`; `bun run --cwd apps/console copy` (in `make check`, with `test/copy.test.ts`)
holds what a script can hold.

- **A label is an action:** verb and object ("Send verdict", "Open Work"), never "Submit", "OK" or "Click here".
- **An error says what happened and what to do next:** "The server cannot be reached. This page retries by itself; check that the
  factory is running." Never a bare "Error" or "Failed", never blame.
- **An empty state says why it is empty and gives the first step:** a title and one `cause` line under it, and at most one
  button. The line says why, with the next step when there is one; it is not a second title.
- **Every StatCard has a `hint`** (never `undefined`): the glossary word for what the figure counts. A figure of the host, an
  Issue, a project or the queue (Capacity, the Issue and project pages, the Pulse's Shipped) uses a word of "The host" or "The figures
  on a card" in `docs/language.md`, whose definition ends in "What to do:" and the step. A Targets KPI is a measure against a
  target: its hint is the glossary word, and the same ⓘ says what it counts and which way is good. An `InfoHint` beside a word
  with a definition longer than two sentences carries "Read more in the language guide"; a Section's or a RowList's `info` takes the same link through `infoOf`; a StatCard's ⓘ holds words only.
- **One word per glossary term:** repo (not repository), artifact (not document), Issue (not item or task), lead (not worker).
  The count words are Not started, In work and Checking, and Planned for a plan row that is no Issue yet (the table in `packages/contract/src/reasons.ts`; `scripts/vocabulary.ts`).
- **Cut what the layout says,** and every word on the voice guide's ban list (leverage, robust, seamless, harness, ...).
- **Not a guide tab.** The concepts are explained in the guide; the Console explains a word where it shows, in two sentences.
- An exception is a line with its reason in `scripts/copy.allow`.

## Done means

1. Playwright's default viewport is 1800×1200; the screenshot suite shoots 1800×1200 dark and light, 1280×800 and
   390×844 for every screen it touches, into the Issue's evidence. `tests/e2e/phone-fit.e2e.ts` proves the fit at
   390, 900 and 1800 wide: no element of `main` ends past the viewport, against live-length content (a bare `grid` has an `auto` column that grows
   to its widest child, so `index.css` gives every `.grid` a `minmax(0, 1fr)` column; a `grid-cols-*` still wins).
2. The lead looks at each screenshot next to the owner's reference images (outside the repo, under `design-refs/console`
   in the factory's home directory) and this file, fixes what falls short, shoots again, and writes down what it compared.
3. The rounds' verdicts (each round's findings P0 to P3 and what changed) are in the evidence; the last round is clean
   in both passes.
4. `make check-fast` passes (the copy rules with it), and so do the Playwright files of what you touched, `phone-fit` among them:
   `make e2e E2E_FILES="work phone-fit screenshots"`. CI runs the whole suite on the pull request; do not run it here (one red
   whole run held a test slot for up to 28 minutes).
