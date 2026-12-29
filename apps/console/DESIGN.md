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

## Where it goes

`docs/design/clear.md` (29 December 2026) is the target: five laws, the frame, the grammar, the acts, a chat as captain, the pages and their order.
Where this file, a page plan in `docs/design/` and that page disagree, that page wins; a ship that builds a part of it changes this file with it.

## Direction

Set here once, so no lead stops to ask for it.

- **Product.** The place where one developer sees what needs him, what his agents are doing, and how well his factory works.
- **Character.** Exact, watchful, unhurried.
- **World.** A plant's control room on a night shift: instrument panels, status lamps, the shift log.
- **Moments.** The Pulse's answers (live figures with their trend), the Chain graph, and the Targets KPIs against
  their targets. Colour lives there; the chrome stays graphite.
- **Signature.** The status lamp: a small dot lit only for something live (a working lead, an open stream, a host under
  load), steady, never pulsing.
- **For a person.** A screen shows what the owner acts on or asks about; a figure only the factory acts on stays under Figures or off screen; an item that needs him says the steps, the machine and the exact command.

## How a screen is built

With basalt-ui 3's design loop, the one procedure for the owner's UIs: the `/basalt-design` skill (with `/basalt-charts` for a chart and `/basalt-app` for the install), the `basalt-*` rules and the `basalt-design-reviewer` subagent, all placed by `basalt-ui init` in `.claude/` and listed in the managed block of `AGENTS.md`. The repo-level record (identity, series, reasoned deviations) is `DESIGN.md` at the repo root; this file is the Console's screen-by-screen brief, and where the two meet the root file wins on the shipped law and this one on the screens. The method applies as written: a concept per screen before code, `data-shot` anchors with their states, `make shot` each round into `apps/console/.shots/seeded` (emptied first): a seeded world and `basalt-ui shot <route> --base --profile app`, since `--dist` has no data; the round draws four widths (390, 1024, 1280, 1800) and the named `states` of `.basalt/` (Work's `as`, Needs you's `mode`, Reading's `who`), and `basalt-ui shot detect --out .shots/seeded` lists what moves between each pair (the peek is not named: it needs an Issue id); review by the reviewer subagent over the boards plus `basalt-ui shot detect`, at least three rounds, at most five before showing the owner. `basalt-ui lint` holds the Console's code and stylesheets: a waiver or a seam is a line of `.basalt/record.txt`, and what predates the laws (the Console's own components on Base UI and Tailwind, and the pages built from them) is counted per file and rule in `.basalt/baseline.json`, which only goes down. Two additions:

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

## Every new page

- **No words of a machine on a page:** no error text, ledger note, ISO time or time zone that is not his. A raw reading
  stays in the sheet of the thing it is about.
- **A machine that is away is grey and said in a sentence.** Red is for what this machine cannot do itself.
- **Before a ship its lead opens the page on the live data of the mini,** not only on the seeded world, and reads every
  line of it.

## The frame

The frame is basalt-ui 3's `AppShell` (`components/shell.tsx`), designed in the basalt-design order. **Question:** is the
factory flowing, does anything wait on me, and where do I go. **Surface:** every screen, desk, tablet and phone.
**Form:** a way (rail or section bar) that shows the places, the rail with the Factory card above them, a header whose right end always says how live the screen is,
filters that belong to their page. **Parts:** `AppShell`, `PageBar` with `filters`, `Menu`; window classes at 840 and
1200 px. **States and copy:** no top line, no pace, no build age, server version or uptime (the commit stays on `GET /health`, the start time on
`GET /v1/host`); the needs count is absent until it is known and while it is zero; the status at the top right is always
drawn (the owner, 28 December 2026: he could not see how live the data is). No figure of the host or the accounts is in the frame but on the Factory card, which names the accounts only while
the forecast speaks or when one lost its login: the host's are the Figures page's, the accounts' the Subscriptions page's.

- **Rail** (from 840 px; icons only from 840 to 1199, open from 1200, the choice kept per browser). The mark and "Factory"
  (on the open rail), then the Factory card, a link to `/` (`docs/design/overview.md`, "The card in the rail"), outside the
  scrolling part. Under it the six places: Factory (the Overview), Yours (its count), Work, Results, Limits and Documents
  (`docs/design/clear.md` "The frame"); New chat (`n`) and Find (`Mod+K`); then the chats
  (`components/talk/chat-rail.tsx`, plan `docs/design/chat-rail.md`). The icon rail draws every place as an icon and the
  chats behind one "Chats" icon that opens them over the page. A project has no place: its page is reached from its name over
  its chats, the Figures page's Projects section, the roadmap and the palette. A place is lit on each of its views and on the pages under them.
- **Places and views** (`lib/views.ts`). Work, Results, Limits and Documents have views; each view is an address and a tab of the
  tool row, and the first stands at the place's own address. The rail, the tabs, the keys and Find read this one list; the table is
  under "The screens".
- **Chats in the rail** (`components/talk/chat-rail.tsx`): what a row shows, which rows stand and how they move is the page
  plan, `docs/design/chat-rail.md`.
- **Section bar** (below 840 px): five places and no More: Factory, Yours (its count), the middle act, Chats, Find. The middle
  is New chat with the field focused; on an iPhone whose Iris records for a chat (`basalt:talk:iris`, `lib/iris.ts`) it is the
  microphone, which hands over with `iris://record?to=factory&chat=<n>`. Chats is `/chats`, the same rows, 44 px high at
  least. Find opens the palette over the page; its address `/find` does the same from cold. Work, Results, Limits and Documents
  are reached through Find, their views through the tabs.
- **Header.** The page's name, "N yours" only while N is not zero (not on a phone, where the bar's badge says it) and the
  status (`components/header/status.tsx`, `lib/live-status.ts`): a dot and words, `Live 09:42`, `Polling 09:42`,
  `Old, 6 min`, `Offline`, `Reconnecting`, the time that of the oldest reading on the screen (the reads that poll and the
  room's own, as the server stamped them). On a phone the dot alone while all is well, with its words when it is not. It opens a menu: which way the screen is read and how
  old its oldest reading is, **Read again** (every query of the screen anew, the page stays, a failed read says so) and
  **Reload the Console** (newest version, stored snapshot and service worker cache left behind, reading position kept;
  off without a server). A new version that has waited two minutes is the words `New version` there and the menu's first
  entry **Update now**: never a line across the page.
- **Head.** Every page starts the same way (`components/page.tsx`): 24 px under the header stands its `Answer`, one
  sentence in 24/32 that says how things are, under it one line of short facts in 13, and at the right end at most three acts
  (`headActs`). The sentence is made by code from the page's own read: by the server where the read has a headline, else in
  `lib/answers.ts`; never written by an agent. The page's name stands in the header and is its `h1`; the answer is an
  `h2`. While the read is on its way the head keeps its height; an old reading greys the words and says "read 14:10"
  (`HeadPart` in `overview/part.tsx`). A page of one thing says the thing's name or state. Inside a panel and an open
  document the title is the same `Answer`. The first section starts at 144, with a tool row at 192; a fault of the
  Overview is the first thing under the row, never above the head.
- **Tool row.** One line under the head (`PageHead` `tools`, basalt-ui's `PageBar`), sticky, only where a page has tools:
  tabs at the left, then search, filters, the period and a page act at the right. The tabs are the views of the place
  (`components/views.tsx`), and the row has no other: what narrows a list is a filter (the verdict of Changes, Reading's "Written for",
  the product of the Library), and Work's switch of lists stands over its list. The Overview is a place with no views and has none, its row as high
  as the others. Tabs that are addresses (the views, a project's sections) are links (PageBar's `{ label, links }`): a right click, a new tab and Back work on them; on a
  phone they scroll sideways and the open one stands in view. Under the head the band keeps to the content's width, its
  tabs are underlined on its rule and 16 px stay under it. Filters are written to the address, so a filtered view is a
  link: Needs you's kind and project, Work's column filters (its table's "+ Filter"), Reading's kind, project and "Show
  all". The row folds them: several share a "Filters" button where the container is narrow. The Figures page's windows
  (machines and targets) stand in the section that owns each. An old address (`?days=30`, `?hours=168`) opens what it
  opened. A project or origin list is a select: its choices come from the data. Beside a chat a room keeps its answer and
  its filters; the chat's tabs name the room.
- **Section.** basalt-ui's `Section divided`: a title, its ⓘ, a count and an end slot. The Console has no section of its own.
- **Everything that names a thing links to it.** An Issue title or an artifact anywhere opens it in the **peek**, a panel on
  the right of the page you are on (below); a modifier-click, "Open full page" in the panel, or a link on the Issue's own
  page opens the page; an item that waits on you opens its Needs you card there from the Pulse (`?peek=needs/<id>`); a project opens its page (`/projects/<name>`); an origin links out to its source (the GitHub issue, the alert).
- **The palette** (Find) reaches every navigation target. Words name first the places (a place or view whose name a word
  starts: `bottleneck`, `flow`, `queued`) and the acts, then what `GET /v1/find` answers, grouped: chats, changes,
  products, plans, documents and agents at work, at most eight a kind (the kind holding the very name or number leads), then
  collections and the way to all documents with these words. A change by its number opens even when nothing is found. On an
  empty query with a change, chat or product in view its acts stand first (below, "Acts"). Then, on every page, what this
  device opened last (Open again, so Enter brings the last one back), every place with its keys and one figure (Go to), and
  what to do (Do: a new chat, change something, the other theme); on touch the places come first and no keys are drawn. The
  commands come with the first letter. A page of an artifact, collection or project also lists This page (copy its link, pin).
  Every row marks the typed words and starts its line shortly before them. From 1200 px wide a preview stands
  beside the list: the highlighted row's title, product, plan, age and the lines around the word (a document's own, else
  what was filed for a change). It is basalt-ui's `CommandPalette`: each row has an icon, a muted reference and a kind
  column, and a command's keys stand in the reference column.
- **Keys** (`?` shows basalt's shortcut list: the commands of `lib/commands.ts` and the shell's own). `g` then a letter opens each place
  (`o` Factory, `y` Yours, `c` Work, `r` Results, `h` Limits, `l` Documents, `t` the chats; `p` Pulse and `f` Figures); `n` a new chat; Mod+K the palette; `/` focuses the first filter of the page bar and searches where a page has
  none; `y` opens Yours in a drawer at the right over any page and closes it (on a phone it leads to `/yours`); Escape
  closes the topmost layer only (a popup, the drawer's open matter, the drawer, the peek), then goes back from a page of
  one thing; `j` and `k` move through the
  rows a page marks (`data-keynav`), a table's rows or a flat list's, Enter opens one (in Reading they open each item as they step); `[` and `]` step a chart's window shorter or longer (the Figures page's targets). A key that runs an action is a command; the row and window keys (`useHotkey` from
  `basalt-ui/shell`) are not in the list. None fires inside a text field.

## Buttons

One look per kind of action (the owner's ask of 2026-12-05: the same kind of button looked different from screen to
screen). The variant says what the action does, the size where it stands.

| Variant | What the button does |
|-|-|
| primary | Commits a form or an answer: Save, Add comment, the writing box's Send, Send answer, Done, Promote, Retry. One per form or set of answers: among several the recommended one (Looks good, Approve, the recommended option), the rest secondary. Also the one action a header or page waits for (Give your verdict, Push what waits) |
| ghost | Leaves, undoes or declines: Cancel, Keep, Discard, Dismiss, Not needed, Turn back, Back to normal, Fold all. Also a control set inside a title, a column head, a pane, a card or a list that writes no answer: a sort, Show more, Switch, a fold, Close, a pin, a comment's edit and delete icons, the given verdict |
| secondary | Any other: Copy, Update now, Columns, steering an account, an option that is not the recommended one, the comment button and count on a picture |
| danger | Destroys what the reader wrote, once confirmed (Delete a comment) |

Primary is filled with the accent, not ink-inverted as the shipped `basalt-*` references draw it: the root `DESIGN.md`
"Deviations" holds that, and it wins. The writing box's Send is the box's primary, drawn by basalt-ui's `Composer`.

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

## Acts

What can be done with a change, a chat or a product is one list (`lib/acts.ts`; plan `docs/design/acts.md`), the same words in
the same order on the right click and long press of every link to it, in "..." on its page, at the foot of its panel and as
Find's first group. `components/acts/` draws it; a page never writes a menu of its own for these three kinds.

## Components

The Console's own, in `apps/console/src/components/kit/`, each with a clean props API on Basalt tokens so it can move to
basalt-ui later (NL4). Take a shipped part first (`basalt-ui parts`); a component stays here only where no part carries
its anatomy.

| Component | Anatomy |
|-|-|
| StatCard | basalt-ui's (`basalt-ui/cards`), fed by `kit/stat-card.tsx`. **Header**: an icon tile, a title, an ⓘ, a subtitle naming the comparison ("against the last 7 days"). **Body**: a large tabular figure, a delta pill (↗ +4, good or bad by `higherIsBetter` or the target) or a verdict (a dot and a word), one sub line that is cut when it does not fit, then a line or bars with three x labels (start, now, end). **Footer**: two key-value pairs. What a card cannot show (a longer sentence, what a figure means, why a value is a dash) is in its ⓘ. The whole card is the link when it has one |
| Lozenge | A state as basalt-ui's `Badge` (a tinted word chip); the tone comes from an explicit map, never from the words |
| KindBadge | The Issue's kind (feature, bug, incident, chore, docs) as basalt-ui's neutral `Badge` with its icon |
| SeatBadge | The seat of an Issue's lead as two or three mono letters (tier H, S, O, then effort L, M, H, X, XX for max: `SH`) beside the Issue on Work's table and a Needs card (never on the Issue page's chain: the seat is the agents') (a Chain node writes them into its line, for a started seat only; Work's table has them as a column the column menu switches on); solid for the seat the current attempt started on, dashed and muted for the one it will start on; the words ("Haiku, high effort — lead role", "Will start on …") are its tooltip, never a model id; none when no seat is known |
| Peek | A right-side panel over the page it was opened from, up to 52 rem wide (the whole content area on a phone), on the `popover` surface step with the overlay shadow, never a border or a scrim. Its header is a mono tag ("Issue 12"), "Open full page" and a close button (tooltip "Close (Esc)"); the body scrolls on its own and holds an Issue's card (its title and state, what waits on the owner, the three latest milestones, what it waits on or blocks: no tabs, no figures, no properties) or the artifact's own view in its narrow form (numbers in the text, a card from below). Not modal: the page behind stays live, so another card swaps what the panel shows. Focus moves in on open and back to the link that opened it |
| Facts | basalt-ui's (`basalt-ui/page`). In a Needs-you item: stacked, a small label above its value, as many columns as the list's own width holds. In the Issue's side properties: the label beside its value. A missing value reads "None", muted (`kit/or-none.tsx`), in the side properties and a Needs-you item |
| Section / Fold | A section is a heading, a rule and space, never a box; a Fold is basalt-ui's `ui/collapsible` with a full-width header button, a caret and a count, and a panel that neither clips nor animates |
| StepRail | One row per event or step: icon, words, a duration bar scaled to the longest (rails shown together share one scale, said in a caption), day and time on the right; a failure is red with its line |
| Meter | basalt-ui's (`basalt-ui/ui/meter`): graphite, warn from 75 %, bad from 90 % (`meterTone`); `Meter bare` is its bar alone |
| Sparkline | basalt-ui's (`basalt-ui/charts`): graphite, a dashed reference line or a banded range, a readout in its label row under the pointer and the arrow keys |
| MiniBars | basalt-ui's (`basalt-ui/charts`): bars on tokens with a readout per bar |
| InfoHint | A small ⓘ beside a domain word; its text is that word's definition generated from `docs/language.md`, never retyped |
| EmptyState, Skeleton | An empty state is basalt-ui's `EmptyState` (the owner's choice, 2026-12-03): the tray icon unless the screen names another, the title, one line of cause and at most one button. A skeleton is a quiet block at the final height of what it stands for (`components/skeletons.tsx` holds one per screen, built from the kit's `Skeleton`, basalt-ui's `ui/skeleton` at that height: a collapsed Needs-you card is 72 to 98 px, a StatCard 273, the trend chart 304 (it also holds the place while the chart code loads, as a 228 px one does for each of Capacity's host charts), an artifact in a Reading pane is one column, `components/reading/pane-skeleton.tsx`), so nothing jumps when the content arrives; the screen is `aria-busy` and named. It never reads "Loading" as text |

## The peek

The decision of Issue 664: a **side panel, not a modal**. A centred modal hides the page it was opened from and wants a
click out; the panel leaves the page (and the Chain graph) readable beside it, lets the next card swap the panel in one
click, and keeps the working screen where it was.

- **Address.** `?peek=issues/<n>` or `?peek=artifacts/<id>` on any page (`?peek=needs/<id>` for what waits on the owner,
  `?peek=plans/<projects>` for a board row's open plan rows on a tablet), with `peekTab` (kept for "Open full page": the card has no tabs) and `peekRevision`
  (the artifact's). A reload or a shared link restores it. Navigating to another page drops it.
- **One handler.** A plain click on any link to `/issues/<n>` or `/artifacts/<id>` opens the peek (`components/peek/host.tsx`),
  so no screen wires it and a new link gets it free. Not intercepted: a modifier or middle click, a link with a `target`
  or `data-peek="off"`, a comparison (`compare=`), and every link on Reading, the Issue's or an artifact's own page (it is already the
  full view). The palette still goes to the page.
- **History.** Opening from a closed panel pushes one entry; swapping replaces it. Escape, the close button and the
  browser's back all close it, and Escape and the button step back the one entry, so the list is exactly as it was: the page
  underneath stays mounted, keeping its scroll and filters. Escape belongs to an open popover, the
  palette or a menu first, and in a field it only leaves the field.
- **Narrow form.** The views do not size to the viewport inside it: an Issue is its card (no tabs, no figures), the artifact's
  comments stack under its document.

## Rules

- The page never scrolls sideways, at any viewport. Shell's `main` clips the x axis; only a container made for it (a wide
  table, the chain's schedule, a project's tab bar) scrolls sideways, inside itself. Text that cannot break wraps anywhere.
- A meter is graphite; it takes the warn tone from 75 % and the bad tone from 90 % of its ceiling, and no series colour
  otherwise. Colour in the chrome is state only.
- No coloured left bar on a card, a block or a quote. No gradient, no glow, no emoji.
- Colour carries state only through the tone map; text is never in a series colour. Load the `dataviz` skill before any
  chart; every chart has a hover tooltip and a table or numbers beside it. Raw colours fail
  `apps/console/test/no-raw-colour.test.ts`.
- **A list of things is basalt-ui's `RowList` with a `size`** (32 one line, 48 two, 72 with a picture): no card, fixed
  columns (place, seat, time), 28 px free at the right for "...". Only time at a station stands bare: his own reads
  "takes 20 min", proving "until 13:29". Text is cut at the row's edge, save his act (29 December
  2026): never cut, Yours on the Overview is a row of 72 with `labelLines: 2`, the second line may be cut, and 12 px
  stand before the time (held at 390 and 1800 in `overview.e2e.ts`). Built so: Waiting and Proving, the stretch's lines, Yours on the
  Overview, a chat's documents and earlier agents, a change's minutes, a collection's pages, what shipped, the
  Library's documents, a product's live changes, open plans and work, the clock's changes, What it left, an Issue's
  documents, lost time, what was tried and Went wrong. The other lists still draw their own rows.
- Every card and row is a link: pointer cursor, hover and focus states, the keyboard reaches it. A row of Set by you
  links by its title alone, as its command is a button of its own.
- Times are relative with the absolute time on hover (none on a time inside a signal's own words, as an EventList body is a
  string, nor on a Set by you row, whose line of since when is one). An origin is a word plus its source.
- Every domain word a stranger would not know (Errand, Decision, Judge, quarantined signal, Queued, Proving) carries an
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
- **Every route renders its skeleton at once** (each place of the rail, a project, an Issue, an artifact, an open card's
  body), and every link to an Issue or an artifact warms its data and its code on hover and focus (the route's loader, run by
  the router's intent preload; the Needs-you cards do the same for a review's artifact and a Decision), so opening it after a
  hover renders with no skeleton at all.
- Fast: routes split, lists over 100 items virtualised, the graph and chart code loaded only where used, interaction
  answers under 100 ms. A screen reads only what it shows, and nothing in advance: a closed palette reads nothing, an open
  one asks the server (`GET /v1/find`) as he types, and Needs you reads the open Issues' cards for titles.

## The screens

The places and their views (`lib/views.ts`), the first view at the place's own address:

| Place | Views |
|-|-|
| Factory `/` | none |
| Yours `/yours` | none |
| Work `/work` | List, Queued `/work/queued`, At work `/work/at-work`, Flow `/work/flow` |
| Results `/results` | Shipped, Look at `/results/look`, Delivery `/results/delivery`, Impact `/results/impact`, Changes `/results/changes`; Pulse `/pulse` and Figures `/factory` until their parts have moved |
| Limits `/limits` | Bottleneck, Machines `/limits/machines`, Subscriptions `/limits/subscriptions` |
| Documents `/documents` | Library, Reading `/documents/reading` |

A change (`/issues/<n>`) and a document (`/artifacts/<id>`) keep their address, as page and as panel.

Each screen answers one question. The question is the design's, and no screen prints it under its title:

| Screen | The question it answers |
|-|-|
| Overview | What holds the factory back, and what came out, is at work and is next? |
| Pulse | What did the factory do, how long does the work last, what is being built and what is done, and what is next for me? |
| Yours | Does anything need me, how long will it take, and can I do it from here? |
| Needs you | What wants my answer, my review or my hands? |
| Work | Which Issue needs a move, and what holds it? |
| Documents | What did he read, what changed, and where is it? |
| Reading | What changed since you looked, and what is there to read? |
| Figures | Is the factory getting better against its targets, and what do its machines and accounts carry? |

- **Overview** (home, `/`; screen plan `docs/design/overview.md`, the rooms below in "The Overview and its rooms"). An old `?show=`, `?state=`, `?project=` or `?origin=` address on `/` leads to Work.
- **Pulse** (`/pulse`, a view of Results; screen plan `docs/design/pulse.md`): five blocks named by one word each. At the desk the left column holds **Activity** (shipped per bucket as quiet bars and leads at work as a line on one axis of Issues, Queued on the right axis; the window 24 h, 7 d or 30 d is the one control on the page), **Building** (a table of the plans a lead builds: the plan over its product, its count of rows shipped, where it stands with Needs you in the warn hue, the end, rows at work) and **Done** (a table of the plans finished in 14 days, latest first, then those built, scheduled for a date or stalled by their nearest date) and **Later** (a table of the plans waiting in git: each initiative's, then the rest by product, with what releases each; not drawn when none waits); a row of each opens the plan in a side panel; the right column holds **Runway** (Runs dry in, Leads at work, Shipped in 24 h and Queued as the panel's strip over every project with work filed: Runs dry in against one day, Running, Ready, Blocked, Planned) over Needs you (`docs/design/next-for-you.md`). The tablet and the phone stack them, Needs you first. The page bar holds no action. The page writes nothing and reads no marker. It has no page filters.
- **Yours** (`/yours`, the rail's place; `docs/design/yours.md`): the read's sentence, the groups and their rows; the open matter beside the list is Needs you's detail. No filter and no kind. The key `y` opens the same over any page, in a drawer (`docs/design/yours.md` "Over any page").
- **Needs you** (`/needs-you`, linked from the foot of Yours): only what waits on the owner. No band of what happened since his last visit and no line of his load: the shipped count is the Pulse's, dropped and turned-away Issues are Work's Done tab, and the acts-per-100 and Errands-per-day figures are the Figures page's Targets. The inbox groups rows by kind and shows project, title and age: the title has the row's full width, and the project's chip leads the line under it (none for a quarantined signal: its group is the intake and its card body names where it is from), with the age. With nothing selected the list spans the page; a selected row keeps its URL and opens beside the list when there is room, or in a sheet on the phone. J and K move between rows; Enter opens the focused row. A Decision
  shows its options as cards: the recommendation marked with its reason, cost and consequence per option, free text last.
  An Errand says what it is. A quarantined signal shows where it came from, when, and a link to its source. Two views under the page header: Yours, and Back at desk (`mode=desk`), the open Errands grouped by where the hands must be.
- **Work** (`/work`, its List): designed in the basalt-design order, and kept short: the owner's verdict of
  2026-12-08 was too much text and too many figures. **Question:** which Issue needs a move, and what holds it. **Surface:** five counts
  on top, factory-wide (At work, Proving, Waiting, Ready, Held: a number and its word, no sub-line; all but Held filter
  Moving, Held opens its own list). The limit and the stalled leads are the Figures page's, not Work's. The switch over
  the list (`as=`) picks it: **Moving** (at work, proving, waiting and ready), **Held**, **Done** (what closed in the last day) and **Chain**.
  **Form:** a list is one line per Issue (a title too long for its column ends in an ellipsis), a chain shows who waits on whom. A line is a state dot with its word, the title with
  its number, the project, why it stands there in a few words (the Pulse's reason, or for a closed Issue how it ended) and its
  age; origin, seat and the age bar are columns the column menu switches on, off on the first visit (a default view of the
  device holds that). **Parts:** `useDataTable` (one table, its filters, search, sort in the `PageBar`, its saved views at the right of the switch) and
  `ChainView`. **Data:** state and reason are the Pulse's (`pulseStateOf`, `pulseReasonOf` in the contract), so its exceptions
  link here (`?state=ready&reason=tests`); a list is the filter on the Issues' state, so a search, a filter or a project
  narrows the one that is shown. **States and copy:** the table holds its rows' height while loading; each list says in a line what
  it means when it is empty; a filtered empty offers Clear filters. On a phone the rows are list cards (title, state and why under
  it, age at the right); the chain is its nested list. The chain's seat codes are named over the graph.
  Below the regular width the chain's schedule is a list of the same cards.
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
- **Documents** (`/documents`, its first view the Library): search over text and comments, the product as a filter, four to open again, the current documents under their plan and what asks him. Its page plan is `docs/design/library.md`.
- **Reading** (`/documents/reading`, the second view of Documents): the index is one table (`DataTable`), its filter "Written for" picks For you (what is addressed to the owner, `forOwner`: a Report no Issue owns that asks for comments or has one of his, or a collection holding one) or Agent output (the rest, lead evidence included), each with its count, and a search over titles. A row is an artifact or a collection (a collection stands for its pages; a pinned one leads and says so, shelves are rows): an unread dot and the title, bold while something in it is unread (the server's `changedSinceSeen`, a never-opened item included), the project, the kind with its pages, pin, author and why Show all brought it back, the revision chip (tinted when a revision exists that his last look did not include), when it last changed, when and at which revision he read it (or Never), and the open comments; a row's menu marks it read or pins a collection. Newest change first. The table keeps what it can at the width: at 1800 all columns; at 1180 the project, when he read it and the comments leave (priority 3); on a phone a row is two lines (title and age; project and kind). Enter or a click opens the item at its own address (`/artifacts/<id>`, `/artifacts/collections/<id>`) and the page becomes a split page (`SplitPage`): the same table, as cards, on the left, the chosen artifact or collection on the right; opening marks it read and the row stays with its dot gone. `j` and `k` move through the rows on the table alone and open each item beside the document. Kind, project and "Show all" are the page bar's; "Show all" brings back the Specs of closed Issues and replaced copies (lead evidence stays in Agent output). Below the wide tier the table shows alone and a chosen item takes the page, with a way back. Nothing here waits for an answer: that is Needs you. Its page plan is `docs/design/reading.md`.
- **A product's page** (`/products/<name>`; plan `docs/design/product.md`): how one product stands (the server's sentence), what came out in pictures, its open plans and its last 24 hours; at the side what is his, what is at work, its chats, documents and parts. `/projects/<name>` of one of its repos leads here.
- **A repo's screens** (`/projects/<name>/…`; plan `docs/design/projects.md`): the name and a switcher between projects (a popover that keeps the tab that is open; the rail has no project list; Escape goes back to the Figures page), a drain in force, then the tabs (Plan with done of total beside it, Checks with the count of findings, Marks with the count of open ones, Setup; a work repo has Checks and Setup) and, at the end of their row, the links to the Pulse, and to Work and Reading with `?project=` (they stand above the tabs on a narrow screen). A `project.yaml` that does not parse is a warn line on Setup. Each tab has its own address and its own reads: Plan (progress and every row with state and why, a row it waits for named by its title; the keys are the agents' and sit on Setup), Checks (below) and Setup (the repo's branch, when its `project.yaml` was last read, whether it is a work project and where CI runs; the merge window's windows, held and waited medians and slowest tenth; the monitors the door routes to the project; a closed fold "Plan keys" with each row's key, what it waits for, the parser's warnings and the pruned rows; and `project.yaml` as a form with each key's meaning from the schema's descriptions and the raw file behind a toggle).
  **Checks** answers, in words the owner acts on, whether the project is all right: two cards side by side, **Production** (a lamp and a verdict, then each open incident or regression as one row that opens its Issue, what waits on him first; History folded) and **Checks** (the sweep's age and what ran, a lamp and the count, then each finding with its age chip, red over 7 days, and who is on it), and under them, folded, what only the agents need: checks that did not run, what agents did on their own, probe settings.
- **Subscriptions** (`/limits/subscriptions`; plan `docs/design/subscriptions.md`): whether the accounts last and what would expire: the answer for now as a heading (a run out further ahead than six days reads "Enough until about" a day) with what goes unused under it, what is left in all as one chart 240 px high, one row per account with Fill first (Pause and Hold for a model in the sheet `?account=`), then the order for short weeks, the offers that run and what ends by itself, in a right column where the page is 80 rem wide, and below both where the week went (one bar for the last week or four, by product and per seat closed). At 1280 by 800 the heading, the chart and the accounts are in the first screen. Every verdict is the package's; `lib/subscriptions.ts` words it.
- **Figures** (`/factory`, a view of Results; plan `docs/design/factory.md`): the agents' side of the factory on one page, six sections in this order, each with its own phase. **Subscriptions**: that heading, a link to the Subscriptions page. **Projects**: the projects that need a look, one line each with, in this order, a production sentence (Incident open since a date, Regressed with where the fix stands, N Issues in Watch, or nothing), the hygiene findings with the age of the oldest (the bad tone past 7 days; checks that did not run are a muted note) and the Issues left; below the regular width each figure is a line behind its column's name; the clean ones are folded into one line (`components/factory/projects.tsx`, the logic in `lib/factory-projects.ts`, the read `GET /v1/projects`); a line opens the project's Checks tab. **Machines**: the likely limit in one line (`GET /v1/pulse`: its name), then two cards side by side where each keeps a readable width: a row per machine (the mini with its load against the ceiling, a step host with CPU and memory, the MacBook and an off host with its last contact, `GET /v1/machines`; each Available, Constrained or Off, why it is held back whole under the list) and the mini's CPU and memory together over the window (24 hours, 7 days, 14 days, in the section's head, where the heading's ⓘ says where counting started, `config/throughput.json`). Behind them the details, each a closed fold (`components/capacity/detail.tsx`): the host over time with its largest processes, the queue over time (`time-chart.tsx`, `?series=` and `?w.trend.window=`), the queue's reasons and where a lead's time goes, the cost and the capacity loop. **Targets**: the six KPIs of the catalogue in one band of compact StatCards (figure, change, the distance to the target when it is missed and the target in the footer; no chart; the sample, the reason for a missing figure and a met target are in the ⓘ), off target first, then those with no target yet (the ⓘ says why), on target and not measured, "N of M targets met" beside the heading and the window (7, 30 or 90 days, `?days=`) in the section's head, its dates in the heading's ⓘ; closed under them the seats, the finders and the judges. **Friction**: a ranked list (the top two with a bar, the count and the change against the window before, the rest folded; the counting lines are in the heading's ⓘ). **Team**: each standing member and the line its last shift ended on. Friction and Team stand side by side from the wide container tier. No figure of pace appears on the page. Every KPI card's ⓘ holds one plain sentence of what it means and which way is good, then what is counted; a KPI with no figure says "Not measured" and, in its ⓘ, why, never a zero. Each KPI card says the change, the last window against the one before, and the distance to its target when it misses; the window is said once, beside the heading.

**The pages of one thing**, reached from a place, the peek and the palette:

- **Issue** (plan `docs/design/issue.md`): what waits on the owner first, the agents' figures last and closed. The shared
  head: the title as the answer, then one line of facts: chips (KindBadge, Lozenge, "On you"), filed, updated or closed,
  size (S, M, L), how long it has been on him, and its agent's page; the project stands in "About". Under it the tool row
  with the tabs. Then one line of what it is (the state's summary where it says more than the chips, else the description;
  "What it is" on Overview takes what this line did not) and, only while an open Decision or a held artifact waits, a strip
  (`Alert`, warn): what to do and one primary button ("Open the Concept", "Answer on Needs you").
  Tabs: Its way (`docs/design/issue-way.md`), Overview, History, Evidence and Asks (its open count is a dot; their
  `?tab=` values are way, overview, activity, evidence, checkpoints; a narrow column drops the quiet counts). A closed
  change lists Its way first and opens on it; an open one lists it second and opens on Overview. Overview opens with "Where it stands" (`RowList`):
  filed, triaged, lead started, submitted and shipped, what waits on him marked, the next one named; then what it is, how
  it came to be, and one closed Fold "How the agent worked" whose line says attempts, active time, turns and cost, and
  which holds the four cards, a table of attempts and the seat, models, account, weekly quota and window points. History is
  the milestones, one row with day and time each; "Show agent steps" (ghost) swaps in the full log by attempt with its
  durations (the agents' steps: lead admitted, started, seated, woken and gone, and the notes that reached it; the owner's own are on Asks). Evidence starts with what the last accepted ship shows (its picture at its own proportions, opened in full on a click, then whether it was tried in use and the address; no picture, no frame), then keeps each ship's detail,
  review, watch and acceptance and folds the attempt number, the commits and the CI rail ("Commits and checks"), then
  the recorded evidence. A right panel ("About") holds the project, kind, size, origin, waits behind and the chain around.
- **Artifact**: a header band (a link back to its Issue with the Issue's Lozenge and project, the title, kind, format,
  author and age, the revision chips, and for a Concept or Spec the verdict as one button whose popover holds the four
  words, each with a one-line consequence under it, and a note; once given it is a Lozenge). The panes follow the width of Reading's right pane, not the window's. Under the header, where that pane is 860 px or wider, the document scrolls beside Contents (a second pane from 1100 px: `react-resizable-panels` through `basalt-ui/ui/resizable`, a drag handle, a size a browser remembers in `localStorage`, minimum 160 px, default 200 px, folding to a 40 px rail). The comments are no pane: they stand in the document's margin (below). Without the Contents pane the contents are a collapsible bar under the header; a narrower pane, the phone and the peek have no margin. Contents is dense: entries are 13 px on 22 px lines, one line each (a long title is cut, the full title on hover), keep the heading's own number, step in 12 px per level and mark the section in view; a level-3 entry shows only under the section in view. The header is two lines: kind, project, who filed it, the revision shown and when the owner read it (with the way back to the Issue), then the title with the revision chips, the Aa menu (the reading size; the revision it is compared with stands under About this page) and the verdict control. The repo chip shows beside the Issue's project only where the artifact's repo is another project. **Open documents** (Issue 11608): from the second artifact opened, a strip of tabs (basalt-ui's `DocumentTabs`) sits above the reader on Reading's detail pane and the artifact page: a link followed from a document opens beside it, a tab closes, pins and reorders, and the set is kept per browser (at most 10, the oldest unpinned gives way). A document comes back where it was read, in Markdown and in an HTML artifact's frame (the browser keeps the last 300 places); the peek has no tabs and keeps no place. A tab holds only an artifact: another site refuses to be framed, so its link opens in the browser. In Reading's left list each row shows the time of its last change beside the title (the absolute date on hover). The document is **centred** in its pane. A `<details><summary>` block in Markdown (the way a Spec keeps to a page) renders closed to its summary line and opens on a click (basalt's `Prose` draws it, as it draws the quote, the code and the table head); a comment on a passage inside it opens it. Reading: 18 px body at line height 1.65 and a measure near 76 characters (Markdown, and every HTML artifact through the Console's reading stylesheet in the frame, which wraps each table in a div that scrolls sideways so it holds the text column), and the Aa menu's three steps for smaller (16 px), default and larger (20 px), kept per browser. An HTML artifact also follows the Console's theme (the page sends the resolved theme and its changes; one that declares no colour scheme gets a Basalt dark base in dark, nothing inverted, screenshots never recoloured), keeps every heading and running text in that one centred column, lets a picture wider than the column (a screenshot, a diagram) use the pane up to its own width, gives a `data-wide` table the same and any other `data-wide` block (a grid, a chart's container) the pane up to its own `max-width`, releasing a wrapper that holds only that one thing so it neither clips nor scrolls it, and opens a picture in a lightbox on a click (arrows, "n / N", Esc, natural size on a second click). The shared template and `public/frame/frame.js` state which rules the Console enforces; `data-measure` keeps a picture in the column.
  **The marks** (`docs/design/artifact-marks.md`): from 900 px of the document's own width a 304 px margin beside the text holds
  one card per comment at the height of its passage or picture, pushed down where two would touch; the one the owner is on
  keeps its height, opens to its full words and is outlined. A comment on the whole document stands on top, one whose
  words are gone at the end. A number, in the order the comments were written, stands at the passage (or on the picture)
  and on the card. A card: number, the section it was said in, one state word (Sending, Sent, Being read, In the text, Later,
  No; only "In the text" is green), his words, below them the answer, long ones clamped to six lines until it is pressed;
  his old words are quoted only where the text no longer says them, "About here" where only the heading was found. Answered
  marks he has seen fold into one line at the end; open ones never fold. Below 900 px and on the phone the numbers stay in
  the text and a tap opens the card from below, the passage still above it, with a step to the next and the last one; only
  the general comment and the comments on the whole (two lines until pressed) stand above the document. A write shows at
  once and a failed one stays with its reason and a retry. A click on a passage in the margin layout opens its card in edit
  mode; a press on a card brings its passage into view and paints it stronger (a darker fill and an underline). Edit (the
  owner's own) and delete show on the open card, on hover and on focus. Selecting a passage opens
  the comment box as a popover anchored under it (above when there is no room, following the passage through scroll), on
  basalt-ui's Popover, on a phone too (it keeps inside the screen). Escape or Cancel closes it; a press outside keeps it.
  It covers the text under the passage while open; the passage itself stays painted. Revisions side by side stay.
  The shared templates follow these rules.

**Old addresses** lead on with their filters, for good: messages in the database, letters and bookmarks hold them. The table is
`lib/old-addresses.ts`, asked by the root route before any page opens; `tests/e2e/addresses.e2e.ts` opens every one:

| Old address | Leads to |
|-|-|
| `/queue`, `/at-work`, `/flow` | `/work/queued`, `/work/at-work`, `/work/flow` |
| `/flow?project=`, `?origin=`, `?state=` (the list that stood there once; `?class=` or `?q=` alone: `/`) | `/work` |
| `/shipped`, `/look`, `/delivery`, `/impact` | `/results`, `/results/look`, `/results/delivery`, `/results/impact` |
| `/changes`, `/changes/<id>` | `/results/changes`, `/results/changes/<id>` |
| `/bottleneck`, `/machines`, `/machines/<place>` | `/limits`, `/limits/machines`, `/limits/machines/<place>` |
| `/subscriptions`, `/accounts` | `/limits/subscriptions` |
| `/library` | `/documents` |
| `/reading`, `/artifacts` | `/documents/reading` |
| `/?show=`, `?state=`, `?project=`, `?origin=` | `/work` |
| `/chain` | `/work?as=chain` |
| `/work?as=board`, `?as=list` | `/work` (Moving) |
| `/work?state=held`, `?state=closed` | `/work?as=held`, `/work?as=done` |
| `/checkpoints/<key>` | `/needs-you?item=<key>` |
| `/throughput`, `/capacity` | `/factory` |
| `/improve`, `/targets` | `/factory` |
| `/kit` | `/` |
| `/projects` | `/factory#projects` |
| `/projects/<name>/work` | `/work?project=<name>` |
| `/projects/<name>/shipped` | `/work?as=done&project=<name>` |
| `/projects/<name>/hygiene` | `/projects/<name>/health` |

## The Overview and its rooms

"Shipped" opens its list, `/results` (`docs/design/shipped.md`): from the count on the Overview, from a bar of the clock (a stretch in the address) and from a product's 24 h figure under it (`?product=`).

This section and the next four are the new pages, as the owner's prototype draws them ("as drawn, with my comments",
2026-12-26) with his 13 points of that day; a number in brackets is the point. Where a point and the drawing differ, the point
wins. Where a new page replaces one, these sections replace "The frame" and "The screens" for it. The prototype lives outside
the repo (the plan rows of talk, overview and desk name it). The frame, the look and the figures hold as drawn (1).

**Rail**, in the order of "The frame" above; still to come in it: Yours' minutes and a deadline that runs, "Just talk" and
"All chats, N ended". No line on top of the page. The card says what
holds the factory back, a 24-hour strip with the limit band, then shipped, at work, queued; it is the way to the Overview. It
is grey while the factory handles it, amber only when an act of the owner helps, red when something in use is down, with the
number and names of the faults. The Overview opens first unless a link or a reload names a place.

**Tool row** (4): a room is a view of its place, so its tabs are the views of that place ("Tool row" above); the room's filters and
"Beside a chat" stand right. Each name's sentence is its tooltip, and no line of text stands under them. Beside a chat a room stands at
`/chats/<n>/<room>`.

| Name | Sentence |
|-|-|
| Overview | What came out, what is at work, what is next |
| Queued | What stands in line, and why the rest cannot start yet |
| Bottleneck | What holds the factory back right now, and its cure |
| Delivery | How long a change takes until it is live, and where the time goes |
| Machines | How loaded each machine is, what runs there and who waits |
| Subscriptions | Whether the accounts last, and what would expire |
| Impact | Who can see the work, and what came of decisions |
| Flow | How work comes in and moves through the factory, and which standing agent acts where |

**At 1800**, left: the sentence (what holds it back and its cure; after an absence, what came out and whether it is well); the
belt of stations, one mark per agent, watches counted apart; under it one line with a small meter each for the mini, the
MacBook, the VPS and GitHub's jobs, load now against its limit, a click opening Machines (5); the clock (shipped, agents, what
limited it, waiting, numbered changes; Day, 7 days, 30 days); products on the same clock, at most sixteen rows, the rest one
row. Right: Queued, At work, Shipped; Look at (at most five, a small picture and what is new: first what he can see,
then documents, upkeep and version bumps last); Yours; Settled without you,
with Undo; Went wrong only while open; the writing box. **At 1280x800** the same two columns. **At 800x1280 and 390**, one
column: sentence, three figures, the rooms as buttons, Yours, Look at, stations, meters, clock, products; at 390 Yours and
Look at stand before the figures.

**Rooms.** At 1800 and 1280x800 a room is one page under the top edge, "Ask about it" beside its figures; at 800x1280 and 390 one
column. Bottleneck: hours by cause at the left, then the sentence, the hours strip, today against the cure, what was changed for
it. Delivery: filed to live, median, split into worked and waited, by product. Subscriptions: the accounts against the forecast
and what would expire. Machines: one row per place (GitHub's jobs and reads are places), load and limit, 24 hours, what runs, who waits and
why not elsewhere; a silent machine is hatched and its row says what happened to its work. Flow (13): sources, queue, the five
stations, repairs coming back, standing agents tied to where they act; the jam is framed and named; "Hold still" stops motion.
Impact shows the links a product's project names; the factory asks for no analytics tool (6).

**Fresh** (2): every page is fed by the change stream (`apps/console/src/lib/live.ts`); while the stream is open a figure on screen
is at most 5 seconds behind a change, and nobody reloads.

**Old and missing.** Every figure knows when it was read. An old reading turns the figures grey under a line "Read at 14:10";
the card says "read 14:10". A figure nobody counted is hatched pale and says "not counted" or "not read", never 0.

**Grammar.** Solid is work, hatched is waiting, outline is still to come, amber outline was for nothing, hatched pale is not
known. Grey is normal, blue is yours or new for you, amber: an act helps here, red: broken, green only the verdict "it worked"
and the dot of an agent at work. The limit's colours live in the band and name themselves in words. An estimate says "about".

**A choice among more than five things** (3) is a searchable list in groups with icon and state, never the browser's own
select; on a phone and an upright tablet it is a sheet from below. "For" in New chat is one, and takes a new product's name.

## The chat

**A row in the rail** is built: its page plan is `docs/design/chat-rail.md`.

**Parts.** A head (where the chat stands as a sentence, one line of facts with its products, "...": the chat's acts); the talk in one column of at most 76 characters; the writing box at the foot (several lines, a picture,
a link). Only what waits for him is a raised card: a plan the side already shows is one line of 40 px with its stop, a plan held before a
step began is a card with "Start n steps" and "Change it in words", a running plan has "Stop the plan". The line over the box
says what the agent is at, with "Stop answering"; where it says nothing, the box's own waiting line says what the chat waits
for. A rhythm has its line with "Stop looking". After Send there is never an
empty place. A handover is one thin line, "A fresh agent goes
on", with "What it was told". A chat ends by itself in three lines and keeps its address. Drafts belong to their chat.

**A talk shorter than its pane starts at the top,** and the room stays between it and the box. It is basalt-ui's
`Conversation`: a sent message stands near the top and the answer grows below it, so a short talk stands where a long one
will go on. Pushed down to the box, its lines would move up with every line that arrives.

**While the agent works** its last three sentences stand under his message, with one grey line for the steps between
("Read 14 files") and one for its helpers ("3 helpers at work", which opens their titles). After the answer all of it folds to
"Worked for 4 min, 3 helpers". The grey lines name no file or command; those are on the agent's page.

**The writing box** is one part: one line at rest with "+", For, the model with its effort and Send. New chat asks "What
should happen?" and offers three chats to go on with. It also stands at the foot of Overview, a product, a plan, a change
no agent works on, Documents and a document, where it begins a chat about what is shown (`docs/design/talk.md`).

**Just talk** is one standing chat with a cup: no product, state, count, plan or notes; "Make this its own chat" under an answer.

**Beside the talk:** Work, Results and Notes, each only where it holds something, and any room brought there. With none
the talk stands alone, centred, 720 px wide. **From 1200 px** the side is 480 px under one row of tabs; an open document
or a room takes more, and there the talk's width is dragged. The talk folds away for a full document or result. **Below
1200 px** (800x1280, 390) the tabs are Talk and those, one drawn at a time. A room (`docs/design/room-beside.md`) is one
more tab on either, at its own address; "+" or `b` puts one there.

**The talk's model** is T3 Code's screen (8): active work in view, settled chats folded away, no terminal in sight. The sessions
stay in herdr-core (9). **Voice** (7): no recording in the page; the text comes from Iris or the keyboard's dictation.

## Yours

Only what nobody else can settle. **Order:** the count and minutes ("Four things, about 8 minutes"); what can be done anywhere;
"At the MacBook", with its minutes and "Start the sitting"; "I try these myself"; "Settled without you", each with Undo. A row is
a title, one line of why, and its time or "when free"; a deadline that runs is amber. **A matter** is its own page with an
address: minutes and place, what was tried, Why you, If you leave it, numbered steps with their buttons, and that the factory
looks by itself (and says when it cannot). The sitting shows one matter at a time.

**At 1800 and 1280x800** Yours opens as a panel beside the page one is on, or as its own page in one narrow column. **At
800x1280 and 390** it is its own page, what a thumb can settle first, "At the MacBook, 8 min" one closed row. A question left
unanswered takes the reversible step and says so.

**A question** is one card (`QuestionCard` of basalt-ui, `components/questions/card.tsx`), the same docked over a chat's box,
in the matter of Yours and under a change's head: who asks, one matter, the answers with the proposed one marked, his own
words, what happens without an answer, "Not now" and "Answer". An answer goes straight to the agent; the talk keeps one
thin line.

## Documents

The Library, a place in the rail, the same Cmd K finds. **Order:** title; one search over text and comments; the product filter
(a searchable list, 3); "Open again" (up to four cards); "Current", by plan, comments as work. Every document row and reader
carries the live line of its plan (ring and "4 of 17 shipped"). **The reader** is the document in the reading measure, with "Where
it stands" (product, kind, date, comments) beside it and each comment at the height of its place; answered ones fold.

**At 1800** two columns below "Open again"; document and its side column in the reader. **At 1280x800** the same. **At
800x1280 and 390** one column: the side column follows the document, comments open as a sheet. An unknown address says so and
offers Documents.

## Tablet

Lenovo Tab M11 (10), taken as 1280x800 and 800x1280 CSS pixels, by touch. **Landscape:** the desk's frame, talk and side panel
beside each other. Wanted and filed with basalt-ui: a rail of icons (List, Factory, Yours, New chat, Chats, Find, Documents)
whose List opens the whole rail over the page. How a control is sized for a thumb: `docs/design/tablet.md`.
**Portrait:** the bar at the bottom (Factory, Yours, New chat, Chats, Find), one column, the side panel as a sheet, the writing
box above the screen keyboard. The **phone** (iPhone 15, 390) has the same bar with the microphone in the middle, which hands
over to Iris. With a coarse pointer a target is at least 44 px and nothing needs hover. Turning keeps page, scroll and draft.
The Mac and the iPhone install it as an app.

## Copy

The words a person reads are part of the screen, built with its layout. They follow the owner's voice guide (`brain/voice.md`,
"UI and product surfaces") and `docs/language.md`; `bun run --cwd apps/console copy` (in `make check`, with `test/copy.test.ts`)
holds what a script can hold.

The words on a place are counted: `make words` prints the words a person reads in the main area of the Overview, Documents, Yours, Work,
Pulse and Figures at 1800 by 1200 over the seeded world (a hidden or clipped element and a closed tooltip do not count). A place keeps
to 60 percent of the count before the text sweep (docs/plan/console-simplify, cs-text-sweep); a definition goes in a tooltip,
never on the page. The one exception is the legend of the Pulse's Timeline view, which keys the axis marks in words.

- **A label is an action:** verb and object ("Send verdict", "Open Work"), never "Submit", "OK" or "Click here".
- **An error says what happened and what to do next:** "The server cannot be reached. This page retries by itself; check that the
  factory is running." Never a bare "Error" or "Failed", never blame.
- **An empty state says why it is empty and gives the first step:** a title and at most one button. A `cause` line under the
  title is optional: give one where the title does not say why, with the next step when there is one; it is not a second title.
- **A StatCard may take a `hint`** (never `undefined`) where its figure needs a definition: the glossary word for what the figure
  counts. None is required. A figure of the host, an Issue, a project or the queue (Capacity, the Issue and project pages, the Pulse's
  Shipped) uses a word of "The host" or "The figures on a card" in `docs/language.md`, whose definition ends in "What to do:" and the step. A Targets KPI is a measure against a
  target: its hint is the glossary word, and the same ⓘ says what it counts and which way is good. An `InfoHint` beside a word
  with a definition longer than two sentences carries "Read more in the language guide"; a Section's or a RowList's `info` takes the same link through `infoOf`; a StatCard's ⓘ holds words only.
- **One word per glossary term:** repo (not repository), document on a screen (artifact in code and the CLI), Issue (not item or task), lead (not worker).
  The count words are Queued, At work and Proving, and Planned for a plan row that is no Issue yet (the table in `packages/contract/src/reasons.ts`; `scripts/vocabulary.ts`).
- **Cut what the layout says,** and every word on the voice guide's ban list (leverage, robust, seamless, harness, ...).
- **Not a guide tab.** The concepts are explained in the guide; the Console explains a word where it shows, in two sentences.
- **A tooltip is at most 25 words and a caption at most 5;** the rule behind a figure goes to the page's design doc.
- An exception is a line with its reason in `scripts/copy.allow`.

## Done means

1. Playwright's default viewport is 1800×1200; the screenshot suite shoots 1800×1200 dark and light, 1280×800 and
   800×1280 (both by touch) and 390×844 for every screen it touches, into the Issue's evidence. `tests/e2e/phone-fit-*.e2e.ts` (a file per width) prove the fit at
   390, 900 and 1800 wide: no element of `main` ends past the viewport, against live-length content (a bare `grid` has an `auto` column that grows
   to its widest child, so `index.css` gives every `.grid` a `minmax(0, 1fr)` column; a `grid-cols-*` still wins).
2. The lead looks at each screenshot next to the owner's reference images (outside the repo, under `design-refs/console`
   in the factory's home directory) and this file, fixes what falls short, shoots again, and writes down what it compared.
3. The rounds' verdicts (each round's findings P0 to P3 and what changed) are in the evidence; the last round is clean
   in both passes.
4. `make check-fast` passes (the copy rules with it), and so do the Playwright files of what you touched, `phone-fit` among them:
   `make e2e E2E_FILES="work phone-fit screenshots"`. CI runs the whole suite on the pull request; do not run it here (one red
   whole run held a test slot for up to 28 minutes).
