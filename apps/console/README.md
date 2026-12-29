# Console

The owner's place for decisions, on a phone and a desktop: a Vite + React SPA (Base UI through shadcn, Tailwind 4, Basalt
tokens, TanStack Router, Query and Hotkeys), installable as a PWA. It holds no logic the API could hold. This is the shell:
basalt-ui's `AppShell`, the command palette, and the screens (the Overview, Yours, the views of Work, Results, Limits and Documents,
and the Issue page; a project opens its product's page (`/products/<name>`, `docs/design/product.md`) from the Figures page's Projects section). `DESIGN.md` "The frame" holds its design.

**Frame** (`components/shell.tsx`; the places in `lib/screens.ts` and `lib/nav.ts`): from 840 px a rail with the Factory card
(`components/overview/card.tsx`), then Factory `/` (the Overview), Yours `/yours` (with its count), Work `/work`, Results `/results`,
Limits `/limits` and Documents `/documents`, New chat and Find, and the chats by product
(`components/talk/chat-rail.tsx`); icons only up to 1199 px. Below 840 px the section bar holds five places and no More:
Factory, Yours, New chat (on an iPhone whose Iris records for a chat, the microphone), Chats and Find.
The header holds the page name, "N yours" only while N is not zero, and the live status (`components/header/status.tsx`). No top line, no pace and no build fact is in the frame (the commit is on `GET /health`, the start time on
`GET /v1/host`); host figures are on the Figures page, account figures on the Subscriptions page and, while the forecast
speaks, on the card.

**Places and views** (`lib/views.ts`, drawn by `components/views.tsx`): each view of a place is an address and a tab. A page that moves
gets one row in `lib/old-addresses.ts` and no route file: the root route (`routes/__root.tsx`) asks that table first, and
`tests/e2e/addresses.e2e.ts` opens every old address.

**Page bar and filters** (`components/page.tsx`, `lib/filters.ts`): a screen's filters are URL fields declared once with
`defineControls` and drawn by its `PageBar`: Needs you's kind and project, Work's
list, state, reason, project and origin, Reading's reader, kind, project and "Show all", the Figures page's windows. A project or origin choice comes from the
data, so its field is a string drawn by `lib/pick-control.tsx`. The old window numbers (`?days=30`, `?hours=168`) still open.

**Palette** (`Mod+K`, basalt-ui's `CommandPalette` filled by `components/palette.tsx`, local matching in `src/lib/palette.ts`,
commands in `src/lib/commands.ts`): words bring the places and commands first, then what `GET /v1/find` answers (chats,
changes, products, plans, documents and agents at work, at most eight a kind), collections and "All documents with these
words" in `/documents?q=`. His comments are found as document hits, which open at the commented words. A change by its number
opens even when nothing is found. With a change, chat or product in view (a peek wins over the page under it) an empty query
lists that thing's acts (`src/lib/acts.ts`) and the commands. Elsewhere it lists Open again first (the documents he had
open), then Recent (the last 8 Issues, artifacts, collections and projects opened, `src/lib/recent.ts`,
`persisted('console-recent')`, kept as `basalt:console-recent`), then This page (copy the link, pin a collection), then the
recently active open changes and the commands. A closed palette reads nothing.

**Keys** (`?` shows basalt-ui's shortcut list: the chords of `src/lib/commands.ts` and the shell's own):
`g` then `o y l t c p f s m i` opens a place, `/` focuses the page bar's first filter or searches, Escape goes back from a page of
one thing once no peek or popup holds it, `j` and `k` move through the rows a page marks with `data-keynav`, a table's rows or a flat list's and Enter opens
one, `[` and `]` step a chart's window (the Targets' days). The row and window keys are
`useHotkey` from `basalt-ui/shell`, so they are not in the list; none fires in a text field.

**Peek** (`components/peek/`, kit `Peek`): a plain click on any link to an Issue or an artifact opens it in a right-side
panel over the current page (`?peek=issues/<n>` or `?peek=artifacts/<id>`, with `peekTab` and `peekRevision`), and the page
underneath stays mounted. One document-level click handler (`PeekHost`) serves every screen: modifier and middle clicks,
links with a `target` or `data-peek="off"`, and every link on the Issue's or an artifact's own page keep going to the full
page. Escape, the close button and the browser's back close it; opening pushes one history entry and swapping what it shows
replaces it, so closing is one step. Escape yields to an open popover or the palette, and in a field it only leaves the
field. The address logic is pure (`lib/peek.ts`); the panel's content is its own chunk. The rules: `DESIGN.md` "The peek".

## Projects

The Projects section of the Figures page (`/factory#projects`, `components/factory/projects.tsx`, the logic in `lib/factory-projects.ts`), is fed by one read, `GET /v1/projects`: a line per project that has Issues left, hygiene findings, checks that did not run or something in production, the worst first, the clean ones folded into one line; each line says production in a sentence, the findings with the age of the oldest and the Issues left. A line opens `/projects/<name>/health`, the repo's Checks. `/projects/<name>` is what opens from **every project chip** of the Console (Issue cards and rows, Needs you, Work's nodes and groups, the palette, Capacity's tables, the Issue page and artifact headers), and it leads to the product of that repo, `/products/<name>` (`routes/products.$name.tsx`, `components/product/`, `docs/design/product.md`): one page per product of `config/products.json`, with the Checks and Setup of each of its repos reached from its parts. A work repo has no product page; its address leads to its Checks. The repo's own screens (`routes/projects.$name*.tsx`, `components/project/`) read top-down: the name, a switcher between projects (a popover that keeps the tab that is open; there is no project list in the rail), the links to the Pulse, and to Work and Reading filtered to the project, and the tabs (Plan, Checks, Marks, Setup; a work repo has Checks and Setup). `/plan` reads `GET /v1/projects/:name/plan` (progress and every row with state and why), `/health` (Checks) the page and `GET /v1/projects/:name/hygiene` (production and the checks; `/hygiene` redirects to it), `/setup` `GET /v1/projects/:name/setup` (the repo's facts and merge window, the monitors the door routes to it, the plan's keys in a closed fold, and the `project.yaml` as a form or the raw file). `/work` and `/shipped` redirect to Work filtered to the project. A project the factory has not read is a 404 and the page says so. The words and sums are pure logic in `src/lib/project.ts`.

## Overview

`/` opens on the Overview; its screen plan is `docs/design/overview.md`. The parts are in `src/components/overview/`, the names of the rooms in `src/lib/rooms.ts`, every word and figure in `src/lib/now.ts`, the reads in `src/queries/now.ts` (`GET /v1/now`, `/v1/places`, `/v1/yours`; the words of the meters and the Machines room are in `src/lib/places.ts`).
A figure leaves `lib/now.ts` sealed with its reading time (`src/lib/sealed.ts`) and only `part.tsx` opens it: old is grey with "read 14:10", never read is a dash. `test/rooms-parts.test.ts` refuses a component that draws a figure another way, `tests/e2e/old.e2e.ts` walks every room with old, refused and missing reads. A new room joins with its line in `lib/rooms.ts` and its components under `src/components/overview/`.
`GET /v1/now` follows the change stream at its own pace (`createNowPacer` in `src/lib/live.ts`): 250 ms after a change, then at most every 4 seconds. No station travels with it: the stream carries the agents at work (`?at-work=1`, `src/lib/at-work-push.ts`) and the page puts them into its cache and onto a chat's cards, so a change of station is on screen within 2 seconds with no read.
An old `?show=`, `?state=`, `?project=` or `?origin=` link on `/` redirects to Work (`routes/index.tsx`, `LEGACY_FILTERS` in `src/lib/work.ts`).
`/work/flow` is the Flow room (`docs/design/flow.md`): words and geometry in `src/lib/flow-room.ts`, the moving squares in `src/lib/flow-moves.ts`, from `GET /v1/flow-map` (at most every second after changes) and `/v1/at-work`.

## Pulse

`/pulse`, the home screen before the Overview, fills the content area (no width cap). The screen plan is `docs/design/pulse.md`. The parts are in `src/components/pulse/`, every word and sum in `src/lib/pulse-page.ts` and `src/lib/runway.ts`; the reads are `GET /v1/pulse`, `/v1/flow/trend`, `/v1/needs` and `/v1/plan-roadmap`.
Two columns at the desk. Left, **Activity** (`activity.tsx`), one `CartesianChart` of what shipped per bucket and the leads at work on one axis of Issues, against Not started (the filed work no lead has taken, `startable` of the trend) on the right, its window the card's own (`w.activity.window`: 24 h by the hour, 7 d in 3 hours, 30 d by the day, `ACTIVITY_BUCKET`); under it **Building** (`building.tsx`) and **Done** (`done.tsx`), two `DataTable`s over `GET /v1/plan-roadmap` (`src/queries/roadmap.ts`, rows from `buildingRows` and `doneRows` in `src/lib/plan-roadmap.ts`): the plans a lead builds, then the ones finished in 14 days, built or set for a later date. A row opens the plan in the table's detail panel (`plan-detail.tsx`). Under them **Later** (`later.tsx`, rows from `laterRows`): the plans written and not yet filed, the initiatives' first, then by product; a row opens the initiative, what releases the plan and the command that promotes it; with none it is not drawn. Right, **Runway** (`runway.tsx`), a `DataPanel` whose strip holds Runs dry in, Leads at work, Shipped in 24 h and Not started, over a `DataTable` of every project with work filed (Runs dry in against one day, Running, Ready, Blocked, Planned), over **Needs you** (`waits-on-you.tsx`, `needs.next`, words in `src/lib/next-page.ts`, screen plan `docs/design/next-for-you.md`). The tablet and the phone stack them, Needs you first.
The headline sentence, the counts line and To read are gone; Reading lists what is new to read. `product-plan.tsx` stays for the plan peek, which no control opens now: a follow-up removes that path.
It lists no Issues.

**The page never scrolls sideways.** The Shell's `main` clips the x axis (`overflow-x-hidden`), a table too wide for the screen scrolls inside its own container, and text that cannot break wraps anywhere. `tests/e2e/flow.e2e.ts` asserts it at the four sizes (1800x1200, 1280x800, 1180x820, 390x844), and with long titles at 1024x768, 1280x800 and 390x844.

## Yours

`/yours` (`routes/yours.tsx`, `components/yours/list.tsx`; page plan `docs/design/yours.md`) is `GET /v1/yours`: its sentence, then the matters in three groups (Here, At the MacBook with its minutes, With your hands), one row per matter with the minutes at the right and an end within a day in amber with its time. `?item=<id>` opens a matter beside the list (a sheet on the phone) as Needs you draws it (`NeedDetail`). Nothing his: the sentence alone. A list that cannot be checked (`blindSince`) or a read that failed says since when. It marks his visit like Needs you, and the rail's badge and the header count are the read's count. `/needs-you` stays, linked at the foot of the page. Under it one closed line, "What you told it to keep to" (`components/yours/standing.tsx`): his standing words with Take back, then **Set by you** (`components/yours/set-by-you.tsx`), each project whose queue switch is not run and each Issue he paused with since when, and under it the line of the kept marks.

## Needs you

`/needs-you` holds only what waits on the owner: the list below, with the item he selected beside it. It shows no band of what changed since his last visit and no load line.
**The visit marker** lives on the server and no read moves it; the owner's `POST /v1/since/visit` is what moves it (a new visit starts after 30 quiet minutes, a return after two hours starts the desk pass). `useVisitMark` posts it once when the tab is visible and he touched it (pointerdown, keydown, wheel or touchmove: a `scroll` event also fires for a programmatic scroll) in the last 120 seconds, at most once per 30 minutes per tab (the first mark of a tab opened from the daily letter's link names its day and is sent even inside that gap), never on focus alone and never from a poll; the shell posts, so any page counts as a visit. Its answer says the absence it ended (`awayFrom`, `awayMs`); after two hours or more the tab keeps it for 20 minutes or until he leaves the first screen (`lib/away.ts`) and reads the head of `GET /v1/now` with `?since=`.

The list has two groups. **Yours** is the Decisions, Reviews, Comment asks, Gates and Errands: `counts.yours`, the number of the view link and the Herdr bar (the rail's badge, the section bar and the header count the matters of `GET /v1/yours`, where Errands for one thing are one) (the page note appears only while a filter is on: "Showing 3 of 10"). **Intake** follows under its own
heading with its own count: quarantined signals and long waits. Within a group the items are grouped by kind (each heading
with its count and an InfoHint). Every
card leads with its title, on the card's full width. The line under it starts with the project, a chip that opens
`/projects/<repo>` (the word "App feedback" when it names none), then the age in the verb of its kind (open, raised, received; the absolute time on hover), a Stale lozenge, and the
Issue's title as a link. Closed, the whole card opens it (the title button is stretched over the card, the links sit above it).
Opened, a Decision says what it is, shows the Judge's note when it passed it on, and lays its options out as cards with the
reversible lozenge, the cost, the reason on the recommended one and the default-if-nobody-answers on the option that is the
default; a recommendation that is a sentence matching no option is a block above the cards with a "Take the recommendation"
button. An Errand says what it is, then its summary, Issue, project, when it was raised and the screen's note. A quarantined signal
says what it is, its source in a person's word and origin, a link to the source (only `http(s)`, `target=_blank`), when it was
received and the screen's note, then Promote and Dismiss.

`?kind=` and `?project=` filter the list (both in the URL and the page bar, each option's count reflecting the other
filter; `?item=` stays the deep link, and the deep-linked item shows even when the filters would hide it).

## Work

`/work` (`routes/work.index.tsx`) is the one place that lists Issues: five counts, then a tab per list (**Moving**: at work, proving,
waiting and ready; **Held**; **Done**: what closed in the last day) and the **chain**, picked by `as=`. A list is one line per Issue
from `GET /v1/flow` (basalt-ui's `DataTable`). The address holds the filters by column name
(`?state=ready&reason=tests&project=argo`, `src/lib/work-url.ts`); saved views and the table's own layout stay on the
device, and the first visit is a default view that hides the origin, seat and age-bar columns (`src/lib/work-table.tsx`).
States and reasons are the Pulse's (`pulseStateOf`, `pulseReasonOf` in the contract, `src/lib/work.ts`). The retired
`as=list`, `as=board` and `state=held` or `state=closed` addresses redirect to the tab that holds them (`workTabSearch`).
The counts are `components/work/summary.tsx`; the limit and the stalled leads are the Figures page's. `DESIGN.md`
"The screens" holds the design.

**Chain** (`as=chain`; `/chain` redirects there). The dependencies between Issues and plan rows across projects from
`GET /v1/chain` with basalt-ui's `ChainView` (`basalt-ui docs ChainView`; its layout is the kit's own: left to right, a
blocker left of the node that waits for it), its own chunk so the list does not carry it. A node is the title, a line with
an Issue's number, the project and the letters of its seat once started, and the state as a word; a plan row has no number and reads
Planned. An Issue node opens the Issue in the peek, a plan row its project. An edge from an open blocker is solid warn, from
a closed one dashed, and the legend names both. Zoom, pan, the trace of a node and the nested list on a narrow container
are the part's. Nodes with no edge and no date are not drawn: the note over the graph counts them. The list's filters pick
the Issues, and every node an edge joins them to stays, so an edge across projects stays readable. With no edge the graph
part says "No dependencies".

**Schedule** (`components/chain/schedule.tsx`, the logic in `scheduleOf` in `src/lib/chain.ts`): every plan row with a
`notBefore` under the project filter, with or without an edge, as a marker on a time axis from now to the last date inside 120
days (at least 7 days), its gridlines and labels from `chartLabels.axis` on UTC days, in mono, a "Now" mark at the left. Each row has a chip
(title, project, date, "in 6 days"); a chip that would cover a later date's dot sits above that chip, so every dot's stem reaches its own chip; the axis thins its labels to the container's width, and the first one is left out when it would touch "Now"; a row whose date has passed and is still not filed
is pinned at Now as "due"; a row past the horizon is in the "Later" cell at the right end with its date. The picture is
`aria-hidden`; a visually hidden table lists the same rows for a screen reader. Below the regular width the band is a list of the same chips.
`tests/e2e/chain.e2e.ts` compares the page with the API on a seeded chain across two projects (`seed-chain.ts`, whose plan dates
are computed from the seed time).

## Subscriptions and Figures

`/limits/subscriptions` (`routes/limits.subscriptions.tsx`) says whether the accounts last: a heading for now
with what goes unused under it, the pool chart, one row per account, the offers that run and what ends by itself (`components/capacity/`, the words in `lib/subscriptions.ts` and
`lib/accounts.ts`; `GET /v1/accounts`). The URL holds the open account (`?account=`); plan `docs/design/subscriptions.md`.

`/factory` (`routes/factory.tsx`)
holds that sentence as a link and the Machines section (`components/factory/machines.tsx`, `lib/capacity.ts`) beside
Targets, Friction and Team. It reads `GET /v1/machines`, `/v1/pulse`, `/v1/throughput`, `/v1/accounts` and the series reads.
Neither page holds a rule: every verdict is the server's or `packages/accounts`'. The URL holds the window (`?hours=`). The
four intents (Fill first, Hold for a model, Pause, Back to normal) are `POST` and `DELETE /v1/accounts/:id/mode`, two
of the listener's writes. The closed fold "Queue over time" (`components/capacity/time-chart.tsx`, a chunk of
its own) reads `GET /v1/flow` and `/v1/flow/trend`: `?series=shipped|running|waiting|notStarted` and a window of its own,
`?w.trend.window=24h|7d|30d`. The page's layout is in `DESIGN.md` and its plan in `docs/design/factory.md`.

## Figures: targets and friction

The Targets and Friction sections of `/factory` (`components/factory/targets.tsx`; the window is `?days=`, the old `/targets` and `/improve` redirect) are ordered by what needs attention: kit `StatCard`s, one per KPI of `docs/product.md` (the `KPI_KEYS` in `packages/contract`, ordered by `KPI_ORDER`), in one band with "N of M targets met" beside the heading, sorted by `groupKpis`: off target first, then those with no target yet, on target and not measured. A KPI card's header is an icon,
the label, an ⓘ and "Last 7 days against the 7 before"; its figure is `formatKpi`; its pill is the change against
`history[length - 2]` in the unit's words, toned by the target (higher is better for `at_least`, lower for `at_most`, toward
the range for `between`, neutral for a trend or no target); its sub line shows only a miss, the distance to the target in words (a met target, a KPI with no figure and one with no target yet say so in the ⓘ, the last with its `targetSource`: why there is none and when one is due); its ⓘ holds the glossary word, one plain sentence (`MEANING`: what the figure is and which way is good), what is counted, the parts of a breakdown and the figures read beside it; it has no chart (the compact band of the Figures page); its footer is the target alone; what was counted is in the ⓘ (a rate names its absolute count first, "58 / 1263", and the ⓘ says it in words). A KPI
with no figure (`measured` false: nothing counted in the window, fewer than three samples under a share or a duration, or the source is not there) shows "Not measured" and
says why in its ⓘ (`Kpi.reason`); it is never a zero. The ⓘ words are the KPI's `definition`, one entry per part (`Kpi.parts`: queued time by reason, time by state, regressions by cause) in the KPI's unit, then the figures read beside it (`Kpi.beside`: the asks, the Spec rate, the working share, the dollars per Issue), each in its own unit. Friction is a ranked list of the kinds that counted anything, most first: the top two in words with a bar, the count and the change against the window just before (`FrictionCount.previous`), the rest in a `Fold`. "Finders" follows (a row per finder: its status, the figure it is judged by, the days until the figure is read again, its Issues, how many moved of those measured, flat, worse, unmeasured, and the list dollars of its Issues; `/v1/finders`), then "Judges checked against what happened" (per judge the answers of the window, how many stood, were too early to say or did not stand, the share and the three newest that did not; `/v1/judgments`), then the muted finders (the quiet ones of the same read, with the reason). Capacity (Issues closed, the load ceiling, the test slot wait, the steps by peak memory, the edges) is in the Machines section, from `/v1/capacity-loop`. Every other number comes from `/v1/kpis`, `/v1/seats` (By seat, the light seat's delivery); the page only subtracts. The
words and the arithmetic are `src/lib/improve.ts`, unit-tested in `test/improve.test.ts`; `tests/e2e/improve.e2e.ts` compares
every card with the API at 7 and 30 days.

## Build

```
bun install                              # at the repo root
bun run --cwd apps/console build         # vite build into apps/console/dist, then bun check
bun run --cwd apps/console typecheck     # the same: the router plugin writes the route tree before bun check reads it
bun test ./apps/console
```

`src/routeTree.gen.ts` is generated by the router plugin and committed (excluded from bun fmt and bun lint). The PWA icons in
`public/icons/` are committed; the sources and the native app icons are in `docs/brand/`.

## The contract with the server

The server's second listener serves `apps/console/dist` as static files and forwards `GET /health` and `GET /v1/*` to the
API with its own `console` token (a write gets it only through the tailnet's proxy, `docs/operations.md` "The Console listener"); an extension-less path falls back to `index.html`. So the app calls same-origin `/v1/...`, with no
auth header and no base URL, and every response is parsed with the schema from `@software-factory/contract`. The service
worker never caches `/v1`: the last snapshot lives in the Query persister (`localStorage`, key `console-snapshot`, 7 days,
invalidated by the build id; artifact and Issue detail queries stay out of it, being large). The listener forwards only the writes of `WRITES` (`apps/server/src/api/console.ts`, listed in `docs/operations.md`);
the app posts JSON to them same-origin. Apart from those, `/marks/toolbar.js` and `/marks/r/*` go to the server's marks handler: an address with `?marks=on` puts
the marks toolbar on the page (kept on the device, `?marks=off` removes it; `src/lib/marks-switch.ts`), and its Send may
file an Issue. And
`/checkpoints/<id>` (in pages already sent; a new page links `/yours?item=<id>`) redirects to `/needs-you?item=<id>`. `GET /v1/stream` (server-sent events) is read by basalt-ui's `createChannel` and bound to the cache by
`bindInvalidation` (`src/lib/live.ts`): a change refetches the `pushed` queries it can alter (`affected` in
`src/lib/policy.ts`: a frame's `kind`, `ref` and `detail` name them; a frame that does not parse, or has an unknown kind,
alters every one). The host's readings (`place`, `load`: once a minute) and the accounts' (`place`, `account`: every 5 minutes) are changes too; the terminal of an agent, the throughput read, the week's spend and a project setup are not pushed.
Lists and the history
are paced per root (`PACE_MS`): read at once on a change after a quiet spell, then at most once a minute, the history every two. A new stream-fed query takes `fed(every)`, `streamFed`, `streamFedUnlessMissing`, `streamInvalidated` or `debounced`, and its root a
row in `policy.ts`. While the stream is on time a stream-fed query is read again only every 5 minutes, the faults every minute, as not all a page shows moves by a change (a sample, a time that passed, a sum that may
get the sum from before it). The server sends a `beat` every 5 seconds with
how long its oldest held change has waited; while that is over 10 s, or no frame came for 11 s, or the stream is not open
(`src/lib/stream-health.ts`), they poll at their `every` (15 s unless said) and the header says `Polling` and why, and a
read once on time again catches up. A `debounced` one (the roadmap, which reads every Issue and plan), the Overview's read and
the chat list are refetched at their own pace after a change (`PACED` in `src/lib/live.ts`). The page names the newest change
it heard of (`x-factory-since`) on its polled reads and on `/v1/now`, `/v1/at-work` and
`/v1/look-at`, so the server's kept answers never hide it (the slow estimate in `/v1/now` alone may be a minute old). A reading the stream holds
current is never shown as old. The channel replaces a connection that stayed silent for 15 s (a half-open socket, or a
machine that slept) and starts over on a 410. The listener marks every API answer `no-store`,
and the app fetches with `cache: 'no-store'`. A restored snapshot is a first paint only: restoring it refetches everything.

## Staying current

`src/lib/update.ts` owns the service worker registration. The worker takes over by itself (`skipWaiting` and `clientsClaim`
in `vite.config.ts`: with `injectRegister: false` the PWA plugin does not default them, and a new worker then waits for ever
behind the one that controls the open window, which was the hard reloads). Chromium activates the new worker when the old one
reports no work, and a `skipWaiting` called as the script loaded is not asked about again if that report never comes. So
each update check also posts `SKIP_WAITING` to a worker still waiting (`public/sw-skip-waiting.js` listens). A long-lived tab or installed app asks for a new
worker when it becomes visible, when it comes online, on every stream `hello`, every minute and when an answer does not match the
contract (`ShapeError` in `src/lib/api.ts`: the server is newer than the bundle; an answer that only adds a field is no
`ShapeError`: it is read as it is and asks for the new bundle in the background). Once the new worker has taken over the
page does not reload under the owner: it loads the bundle at the next navigation to another screen (`reloadOnNavigation`,
called from the router's `onBeforeLoad` in `main.tsx`), or when the tab hides (`reloadNow` in
`src/lib/policy.ts` holds the rule, and never while a field has focus or a textarea holds a draft); a quiet tab is someone
reading, so no idle timer reloads it. The reload keeps the reading position: `src/lib/scroll-keep.ts` stores the scroll of every
container marked `data-scroll-restoration-id` by address before it and puts each back once the screen's skeletons are gone and
its content reaches the position. The router's `scrollRestoration` keeps the same containers across back and forward. A screen that has no data
because of a `ShapeError` is the exception: it shows its skeleton (`useScreen`, `src/lib/screen.ts`) and reloads the moment the
worker is in; after 20 s without it the screen says "This Console is older than the server. Reload the page to update it".
Any other failure says the status.

The frame shows no build fact; an update that is on its way in is silent. A build that has not taken for two minutes (`UPDATE_STUCK_MS`, a draft or a focused field held the reload) is the
words `New version` in the header's status and `Update now` in its menu, which forgets the worker and its caches and loads
the page from the network (`updateNow`). The status also says how old the screen is (`lib/live-status.ts`): a read is stale
when its data is older than its poll interval and 15 s (`staleReads`, `src/lib/freshness.ts`; the interval is the
observer's `refetchInterval`), and a room adds the time its server stamped (`lib/screen-reading.ts`). Its menu has
`Read again` (every query of the screen) and `Reload the Console`. `tests/e2e/update.e2e.ts` swaps the build under an open
page (`tests/e2e/build-swap.ts`) and sees the new build id without a reload by hand.

## Speed

Every screen renders a skeleton at its final height while its first read loads (`src/components/skeletons.tsx`). A link to
an Issue or an artifact warms the read and the chunk on hover and focus: the two routes have a loader that starts the query
(`prefetchDetail`, `PREFETCH_STALE_MS`, 30 s) without waiting for it, which the router's intent preload runs, and a Needs-you
card does the same for its review's artifact and its Decision. No page reads a list in advance for the palette, which asks
the server as he types (`queries/find.ts`); Needs you reads the open Issues' cards for titles. `tests/e2e/speed.e2e.ts`
holds the skeleton, the update and the hover guarantees and shoots every skeleton.

The stream does not invalidate everything. Changes that arrive within 250 ms of each other (at most 1 s after the first of a
burst) invalidate, once, the lists and the pages they can alter; the aggregates (on `/factory`: KPIs, friction, finding
classes; on Figures: the queue over time) wait for a 2 s pause (at most 10 s). Accounts and machine are not in the stream and only poll. The
first `hello` of a page joins the boot's requests (`cancelRefetch: false`) instead of cancelling and repeating them. Chunks: the entry holds the shell and every route's screen but two: `/_reading/artifacts/$id` (the Markdown renderer) and `/work` (`ChainView`, basalt's table, board and chain) are split routes, each a chunk of its own. The libraries are chunks loaded beside the entry: TanStack, Base UI and floating-ui as `vendor`, basalt-ui's scripts as `basalt` (with them the entry passed the precache limit), React, the icon set and the Markdown stack as `react`, `icons` and `markdown`, and the zod schemas as a `zod` chunk loaded first (it sets zod's jitless mode before any schema is built, see `src/lib/zod-csp.ts`). All of them are precached by the service worker, and `scripts/chunk-budget.ts` (run by `build`) fails when a file has less than 400 KiB under the 2 MiB limit. A list is virtualised only where it can grow to hundreds (none today); the lists hold a handful of rows.
Keys must not carry a timestamp that moves with each answer, or the row is rebuilt on every refetch.

## Tokens

`src/styles/tokens.css` (and the series sheet `src/styles/basalt.tokens.css`, written from `src/basalt.tokens.ts`) is generated by `basalt-ui` and committed; both scripts run `basalt-ui sync` from the repo root, so `tokens:check` also holds the managed rules, skills and presets current:

```
bun run --cwd apps/console tokens         # regenerate
bun run --cwd apps/console tokens:check   # fails when the file is stale
```

`src/styles/index.css` imports `basalt-ui/bridge.css`, which bridges the `--basalt-*` tokens to the semantic colours, radii and fonts shadcn's classes use, and adds the Console's own rows
(`@theme inline`). The theme is the `data-theme` attribute, set in `main.tsx` before first render from the OS, or from the
override the palette stores (`src/lib/theme.ts`, `persisted('console-theme')`, read before first paint by `public/theme-init.js`). The manifest and `<meta name="theme-color">` read their colour from
`tokens.css` at build time.

## Chats

`/chats` begins a chat (For: one or several products) over three chats to go on with (where no open rail lists them, the chats by product); `/chats/<n>` is one chat: the talk, the line that
says what its agent is at, the box. A message is kept on the device under its own id until it is stored, so a lost answer or
a restart stores it once. Also reached by `g t`, New chat (`n`) and the phone's Chats. Opened on the mini
itself the pages read and a send is refused. Plan: `docs/design/talk.md`.

## Documents

`/documents` is the place (`g l`): search over text and comments, the products, the four documents he had open, the current
ones under their plan, and beside them what asks him, what became of his comments and what was measured
(`docs/design/library.md`). `/documents/reading`, the list of every artifact and collection with its document beside it, is
its second view.

## Reading

`/artifacts/<id>` (`?revision=n&compare=m`) is where the owner reads a Concept, Spec, Report or Decision, marks text and
gives the verdict. A lead hands one over with the CLI:

```
factory artifact submit <issue> --attempt <n> --kind spec --title "..." --content @artifact.md
factory artifact submit <issue> --attempt <n> --kind report --title "..." --content @artifact.html --content-format html
factory artifact revise <artifact> --content @artifact.md --note "what changed"   # after a verdict of Changes
```

`factory artifact submit --help --full` has the rest. Start from `templates/artifact.md` (TLDR first, then the decision, options,
risks, proof; tables with the minimum separator `|-|-|`) or `templates/artifact.html`: self-contained, Basalt's tokens as
CSS variables with light and dark, semantic classes (`callout`, `table-wrap`, `pre`, `figure`), pictures as inline SVG or
`data:` URLs. The page of a planning sitting starts from `templates/plan-page.html`: the same head and rules, then the verdict,
the order (the SVG of `factory plan graph`), the figures, the decisions, what lies beyond, a card per row, the exhibits and the
bounds. Both token blocks are generated (`bun run --cwd apps/console templates`, `templates:check` in `make check`).
An HTML artifact starts from the template and declares `color-scheme`; the CLI's `artifact submit` and `artifact new` help say so.
A diagram is a figure in an HTML artifact, never ASCII art in a fenced block: `bun apps/console/scripts/diagram.ts <file.mmd> --caption "..." [--width 960]` renders Mermaid to a `<figure>` with Pele (a `devDependency`; its CSS variables are mapped to the tokens by the template's `.pele` rule, so the theme re-colours it), and the frame's wide track gives a figure wider than the column the pane.

**What the frame enforces on an HTML artifact** (`public/frame/frame.js`, `public/frame/lightbox.js`; the template's head lists
the same rules for the author):

- **Theme.** The artifact follows the Console's theme, not the system's. The page sends `theme` (`light` or `dark`, from
  `document.documentElement.dataset.theme`, `lib/theme.ts`) in `factory.render` and `{type:'factory.theme', theme}` when it
  changes; the frame sets `data-theme` and `color-scheme` on the artifact's `<html>` and a `<meta name="color-scheme">`, so a
  toggle re-themes an open frame without a reload. The artifact's own `@media (prefers-color-scheme: …)` rules are rewritten to
  hold for the Console's theme instead of the system's. The template's tokens key dark on `:root[data-theme='dark']` as well as
  the media query. An artifact whose CSS names no scheme (no `color-scheme`, no `prefers-color-scheme`, no `data-theme`) gets a
  Basalt dark base in dark, appended after its CSS: the page and text colours from the dark tokens, links, and the pure light
  greys and whites it paints with (a card, a table header, code, a rule) swapped for the dark surfaces, found by the computed
  style of each element before the base exists. Nothing is inverted, an `img` is never recoloured, and an inline SVG that draws
  on the page stays a light plate. One that declares a scheme is left to its own CSS.
- **One text column.** Paragraphs, lists, definition lists, quotes and every heading share one centred 76-character column with
  one left edge, wherever they sit (header, aside, nested wrappers, a wrapper with its own `max-width`, which is centred in the
  pane). The measure is registered as a length on `body`, so a heading's larger font does not widen it.
- **Wide media.** An `img`, `video`, `canvas`, an `svg` outside a figure, a `figure` without `data-wide` or a `data-wide` table that is wider than the
  column and fills it leaves it: it is as wide as it is, up to the pane less the page padding, centred on the pane, never
  upscaled. A smaller one, a picture that a table cell, a row or a list holds, and one the artifact sized itself stay put;
  `data-measure` keeps one in the column.
- **Wide blocks.** Any other block with `data-wide` (a two-column grid, a card grid, a chart's container, a `figure`) takes
  the pane less the page padding, up to its own `max-width` in px; what it holds lays out inside it as written, and a table in
  it fills its container. A block has no width of its own, so on a `figure` the attribute asks for the whole track: a picture
  with a width of its own stays that size, centred in it, and one with a `viewBox` alone scales to it. A figure without
  `data-wide` is wide media and keeps its picture's width.
- **Wrappers.** A wrapper that holds only one of these (`<div class="table-wrap">` with `overflow-x: auto`, or one with a
  smaller `max-width`) is released while it is on the track (`data-factory-released`), so a table wider than the pane scrolls
  in the Console's wrapper alone. A wrapper whose content scrolls or spills past its height (now, or once on the track), and
  one a row, a grid, a cell or a list holds, keep their contents.
- **Lightbox.** A click (or Enter) on a picture (an image of 200 px or more, an svg of 160 px or more, a figure that holds one;
  not one in a link) opens it in a fullscreen `<dialog>` inside the frame: Esc, the close button or a click beside it closes,
  arrows and buttons step through every picture of the document with an "n / N" counter and the figcaption, a second click
  shows the natural size and a drag pans. It opens only with no text selected and the pointer where it went down, so the
  comment flow is untouched, and the dialog lives outside `<body>`, which the annotator indexes. No network, no dependency.

Markdown is rendered with `basalt-ui/content`'s untrusted arm: raw HTML is dropped and a link keeps only `https:`,
`mailto:`, `tel:` and same-origin addresses. An image loads
only over `https` from a host the owner lists in `FACTORY_CONSOLE_IMAGE_HOSTS` (comma-separated `host` or `*.domain`, in
`~/.config/factory/env`, none by default, a restart applies it): the page's CSP is `img-src 'self' data:` plus those
hosts. A picture linked from a listed host is copied at hand-over and shown from the copy, so the link's end does not matter; in an HTML artifact the server inlines the copies. Any other image, or one with no copy whose link fails, shows a dashed "picture not shown" block with the alt text and the reason; `factory artifact submit` and `revise` refuse such a picture up front (an HTML artifact's `<img>` is a `data:` URL or a copied picture). A lead links shots from a listed
host (for a private bucket a presigned URL, `imgcli private <file> --json`; `raw.githubusercontent.com` is not listed) or inlines
them in an HTML artifact. A blocked image's alt text names the host in its tooltip, and `factory artifact submit --help --full` says so to the lead. HTML runs in
`<iframe sandbox="allow-scripts" src="/frame.html">`, a separate document: the listener serves `/frame.html` and `/frame/*`
(`public/`) under their own CSP (`default-src 'none'`, no `connect-src`, `frame-src`, `form-action` or `base-uri`; images
and fonts from `data:`; `sandbox allow-scripts`), so the artifact's inline script runs while nothing leaves the frame, and
the page keeps `script-src 'self'` (a `srcdoc` frame would inherit it). The page posts `{type:'factory.render', html}` once
the frame has loaded; `frame/frame.js` writes it into the document and adds `frame/annotator.js`, which posts
`factory.ready` and `factory.select` back and paints `factory.highlight` with the CSS Custom Highlight API. Each side
believes only its parent or its own frame's window, in the exact shape (zod on the page). A quote is the selected text with
whitespace folded to single spaces: the API anchors it on the artifact's readable text. A comment also records which
occurrence it is (its 0-based number among the quote's matches in that text) and about 32 characters before and after it;
the page and the frame paint, scroll to and open a passage by the same resolver (`resolveQuote` in `lib/artifact.ts`,
mirrored between `anchor:begin` and `anchor:end` in `frame/annotator.js`, both run by `test/anchor.test.ts`): the occurrence
with the same text around it, then the number, then the first one under the stored heading path, then the first one, which is
all a comment made without them gets. In a later revision the server says where a comment stands (`now`: the words the
answer stated, else its own words, what replaced them, or its heading, "About here"), and the page paints that.

**Comments on pictures.** A picture is commented like a passage, with an `image` anchor in place of the quote: its place among the
document's pictures (the lightbox's list), the hash of its `src` as written (`srcHash` in `packages/contract/src/image-anchor.ts`,
FNV-1a, eight hex digits), its caption or alt text, and optionally a spot on it (`x`, `y`, 0..1). The API derives the quote
from it (`Image 2: Queue screen · spot 42% / 63%`), so the lead reads and answers it as any comment. A later revision finds the
picture by the same hash, else the same label, else (only for a picture that had neither) its place (`resolveImage`, mirrored
between `image:begin` and `image:end` in `frame/lightbox.js`, both run by `test/image-anchor.test.ts`); a replaced picture leaves
its comment without a place (at the end of the comments, under no number) rather than moving it onto another one. The server
tells which comments still have a place by reading the
pictures from the source text (`imageRefs`), which cannot see sizes or links, so it is approximate; the frame and the page place
the marker exactly. In an HTML artifact the lightbox script, once the page has sent `factory.images`, shows a comment button on a
hovered or focused picture (`C` on a focused one), a count badge on a commented one, and in the viewer a "Comment" and a "Mark a
spot" button (the next click drops a pin), numbered pins and the picture's comments in a side list; it posts
`factory.image` (open the comment box here) and `factory.image-open` (a badge or pin was clicked) and takes
`factory.image-focus` (a card was clicked: scroll to the picture, or open the viewer with its pin when it marks a spot). All of it
is built outside `<body>`, so the annotator's text index is untouched. A Markdown image has the same button and badge
(whole-picture comments only: Markdown has no viewer, so no spot); a card in the margin shows the picture's thumbnail
where the page can load it (`pictureSources`).

**Reviewing** (`lib/review.ts`, `components/artifact-comments.tsx`, `artifact-toc.tsx`). A comment, an edit and a delete show
at once and are sent in the background: each write is kept in local state, marked "Sending", until the server has answered and
the artifact has been read back; a failed one stays on its card with the error, Retry and Discard (Undo, Keep), the text never
lost. A click on a highlighted passage (Markdown directly; the frame posts `factory.open` with the quote) opens its card in
edit mode when the comment is the owner's and scrolls the card into view; a click on a card scrolls the document to its passage.
Comments stand in the document's margin from 900 px of its width, each card at the height of its place, and below that as
numbers in the text whose card opens from below (`components/marks-margin/`, `lib/doc-marks.ts`; the rules are
`DESIGN.md` "The marks"). Links: `#anchor` scrolls inside the document, an `http(s)` link opens a new tab (the frame posts
`factory.link`; the page opens it with `noopener`), a link to an Issue or an artifact opens that page, anything else is plain
text with its target in the tooltip. The table of contents is the document's headings (the frame posts `factory.headings`
and `factory.section`, and takes `factory.goto`): where Reading's pane is 1100 px or wider the contents are a pane beside the document, the section in view marked as the document scrolls (the last headings at the end of the document count as in view);
narrower, a collapsible "Contents" bar under the header. The owner gives one of three verdicts: Looks good (with an optional note; the lead applies the note and every open comment),
Changes (needs a note) and No longer applies. Each verdict button carries its consequence (`VERDICT_CONSEQUENCES`) in a tooltip and as its
accessible description (`VerdictButton`); nothing is printed under the buttons. The API and the CLI still accept `with_notes`
and store it as `looks_good`.

## Marks

`/projects/<name>/marks` lists what the owner marked on the project's running pages (`GET /v1/marks?repo=&state=all`),
grouped Open, Answered, Kept for the next sitting, newest first; the tab counts the open ones. A row holds his words as
written, the page and component path, the viewport, the answer with the lead's note, the Issue, "Reopens #n" and the
crops (`GET /v1/marks/<n>/crops/before|after`; "Crop pending" while there is none, the reason once it failed, the after
crop for an applied mark alone). Unsent marks and `[probe]` marks are never shown. It is read-only: the lead answers.
Yours shows "N marks are kept for the next sitting" at its foot, linking to the tab: not a kind, not in
his count, no button. The words and counts are `src/lib/marks.ts`.

## The Issue page

`/issues/<n>` (the Issue's number; the API takes `12` or `issue_12`) reads `GET /v1/issues/:id` and `GET /v1/chain`, nothing
else. A header (kind, state, project chip, title, summary, the owner's next moves as links, the facts), then, where the page's
own column is 50 rem or wider (a container query), two columns: tabs on the left and an aside on the right (Properties; the Chain
around this Issue, Waits on and Blocks); narrower, the aside stacks under the tabs. The tab is the URL's `?tab=way|overview|activity|evidence|checkpoints` (the bare
address is Its way for a closed change and Overview for an open one; history is replaced, not pushed). Overview: what it is, a StatCard row (active time, turns, tokens out, cache read
share; bars per attempt from two attempts), the attempts, and how it was filed and amended (`triage`). Activity: the event
log in words as a StepRail per attempt. Evidence: each ship with its commits, review, acceptance, watch and verify runs, then
the evidence. Checkpoints: Decisions with their options, artifacts, the notes you sent; the tab shows how many wait on you.
The pure model (tabs, groups, series, chain links, tones) is `src/lib/issue-page.ts`. Every figure is the API's, only
phrased; no id is on screen. A Needs you card and a Pulse row link to it. It is read-only on purpose: the Console never cancels an Issue. An open
Decision links to `/needs-you?item=<id>`, an artifact to `/artifacts/<id>`, where the answer is given.
`tests/e2e/issue.e2e.ts` compares the page's numbers with the API's.

## Kit

`src/components/kit/` holds the Console's own components (StatCard, Lozenge, KindBadge,
Section and Fold, StepRail and TimeChart (`kit/time-chart.tsx`, basalt-ui `Lines` with a reference line), InfoHint, EmptyState, Skeleton), each on Basalt
tokens and, where one fits, basalt-ui's parts (`StatCard` is a feed into basalt-ui's card; a sparkline is basalt-ui's own).
An InfoHint's text is the word's definition from `docs/language.md`: `scripts/language.ts` writes
`src/lib/language.gen.ts` (`bun run --cwd apps/console language`) and `language:check` in `make check` fails when it is
stale.

## Colours are enforced

`test/no-raw-colour.test.ts` fails on any colour literal in `src`, `index.html` and `vite.config.ts` except the generated
`tokens.css`, `basalt.tokens.css`, `basalt.tokens.ts` and `routeTree.gen.ts` (`basalt.tokens.ts` is the chart palette, validated with the dataviz skill's script): hex, colour functions, `color-mix` with a literal argument, named colours used as
values, and Tailwind palette utilities (`bg-red-500`, `border-white`, `bg-[#123]`). The rule is `test/raw-colour.ts`, with
its own passing and failing samples in `test/raw-colour.test.ts`. Use a semantic class (`bg-card`, `text-muted-foreground`)
or add a token to the bridge.
