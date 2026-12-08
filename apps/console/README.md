# Console

The owner's place for decisions, on a phone and a desktop: a Vite + React SPA (Base UI through shadcn, Tailwind 4, Basalt
tokens, TanStack Router, Query and Hotkeys), installable as a PWA. It holds no logic the API could hold. This is the shell:
basalt-ui's `AppShell`, the command palette, and the screens (Pulse, Needs you, Work, Reading, Projects, Capacity,
Targets and the Issue page). `DESIGN.md` "The frame" holds its design.

**Frame** (`components/shell.tsx`; the places in `lib/screens.ts` and `lib/nav.ts`): from 840 px a rail with one section,
the seven places (Pulse `/`, Needs you, Work `/work`, Reading `/reading`, Projects, Capacity `/capacity`, Targets
`/targets`) with the needs count, and under them the build, server version and uptime (`components/header/build-block.tsx`);
icons only up to 1199 px. Below 840 px the section bar holds the first four and More the rest. The header holds the page
name, the flow line of `GET /v1/pulse` (`lib/pulse.ts`), "N need you" and basalt-ui's `ConnectionIndicator`. Host and
account figures are on Capacity, not in the frame.

**Page bar and filters** (`components/page.tsx`, `lib/filters.ts`): a screen's filters are URL fields declared once with
`defineControls` and drawn by its `PageBar`: Needs you's kind and project, Work's
state, reason, project and origin, Reading's kind, project and "Show all", Targets' and Capacity's window. A project or origin choice comes from the
data, so its field is a string drawn by `lib/pick-control.tsx`. The old window numbers (`?days=30`, `?hours=168`) still open.

**Palette** (`Mod+K`, `components/palette.tsx`, pure logic in `src/lib/palette.ts`): every navigation target (an Issue by
title or by number, a number not in the loaded list included; a project by name; an artifact; a collection; each screen with
its key), the theme and a reload. An empty query lists Recent first (the last 8 Issues, artifacts, collections and projects
opened, `src/lib/recent.ts`, `persisted('console-recent')`, kept as `basalt:console-recent`), then This page (actions on the thing in view, a peek winning
over the page under it: copy its link, copy the `factory` command that shows it, open it in Work, answer it, pin a
collection), then the recently active Issues and the commands.

**Keys** (`src/lib/shortcuts.ts`, the one list; `?` shows it as an overlay by group, `components/shortcuts-dialog.tsx`):
`g` then `o n c a p t i` opens a place, `/` focuses the page bar's first filter or searches, Escape goes back from a page of
one thing once no peek or popup holds it, `j` and `k` move through the rows a page marks with `data-keynav` or a table's rows and Enter opens
one, `[` and `]` step a chart's window (the Pulse's time chart, Targets' days, Capacity's hours). All through
`@tanstack/react-hotkeys`; none fires in a text field.

**Peek** (`components/peek/`, kit `Peek`): a plain click on any link to an Issue or an artifact opens it in a right-side
panel over the current page (`?peek=issues/<n>` or `?peek=artifacts/<id>`, with `peekTab` and `peekRevision`), and the page
underneath stays mounted. One document-level click handler (`PeekHost`) serves every screen: modifier and middle clicks,
links with a `target` or `data-peek="off"`, and every link on the Issue's or an artifact's own page keep going to the full
page. Escape, the close button and the browser's back close it; opening pushes one history entry and swapping what it shows
replaces it, so closing is one step. Escape yields to an open popover or the palette, and in a field it only leaves the
field. The address logic is pure (`lib/peek.ts`); the panel's content is its own chunk. The rules: `DESIGN.md` "The peek".

## Projects

`/projects` is one table on TanStack Table (`components/project/table.tsx`; sorting, filters, stored choices and the lamp in `lib/project-table.ts`) fed by one read, `GET /v1/projects`, which carries every figure and the digest the row previews on hover; one row per project in the owner's Herdr groups, busiest first, a card per project below 40 rem; a row opens `/projects/<name>`, and so does **every project chip** of the Console (Issue cards and rows, Needs you, Work's nodes and groups, the palette, Capacity's tables, the Issue page and artifact headers). The page (`routes/projects.$name*.tsx`, `components/project/`) reads top-down. Its header holds the name, a project switcher (a popover that lands on the tab that is open; there is no project list in the rail), the links to the Pulse, and to Work and Reading filtered to the project, and the tabs. The project's own address is the first screen, built for 1800 by 1200 with no scrolling: a health band of three answers (production: incidents, regressions and what is in Watch; the checks: the hygiene probes that found or failed; the project files: a `project.yaml` or plan that does not parse), then Moving now (In work, with how many run and the reasons of the rest, five rows), Next (Not started with its largest reasons, five rows, and the plan rows no Issue is on yet, which are Planned and never summed with the three counts) and Shipped (the hourly bars of 7 days and the newest five); each list ends in a count that opens the tab with the rest, and nothing is shown twice. The other screens are tabs with their own address and their own reads: `/work` (every open Issue, sortable, from the cached `GET /v1/flow` so it is as live as the Pulse), `/plan` (`GET /v1/projects/:name/plan`: every row with state, reason and progress), `/shipped` (production and the last 7 days by day), `/hygiene` (`GET /v1/projects/:name/hygiene`: the probe catalogue with each probe's last run, the newest pass's findings and how each ended, the last five passes) and `/setup` (`GET /v1/projects/:name/setup`: the `project.yaml` as a form with each key's meaning from the schema's descriptions, the raw file behind a toggle, and the monitors the door routes to the project). Every tab also reads `GET /v1/projects/:name` (counts, hourly and daily shipped, Watch, incidents and regressions, the monitors). A project the factory has not read is a 404 and the page says so; a work project is shown to the owner only. The words and sums are pure logic in `src/lib/project.ts`.

## Pulse

`/` is the home screen and fills the content area (no width cap); `/flow`, its old address, redirects here with its search. Each
screen of the navigation shows the question it answers under its title (`purpose` in `src/lib/screens.ts`, the table in
`DESIGN.md`). The screen plan is `docs/design/pulse.md`. The parts are in `src/components/pulse/`, every word and sum in
`src/lib/pulse-page.ts`, the reads only this screen makes (`GET /v1/endeavours` in
`src/queries/pulse.ts`; `GET /v1/done` in `src/queries/done.ts`, polled every 5 minutes, with its words in
`src/lib/done-page.ts`); `GET /v1/open-for-you` (`useOpenForYou` in `src/queries/needs.ts`); the rest is `GET /v1/pulse`, `/v1/flow`, `/v1/flow/trend`, `/v1/needs`, `/v1/accounts` and
`/v1/machines` (`useMachines` in `src/queries/figures.ts`, shared with Capacity, whose names for a limit, tone of a machine's
state and CPU clamp the Pulse reads from `src/lib/capacity.ts`).
The Products card above Done is the roadmap (`components/pulse/board.tsx`, screen plan `docs/design/board.md`): one row
per product from `GET /v1/roadmap` (`src/queries/roadmap.ts`), its words and geometry in `src/lib/roadmap-page.ts`; at 1200 px and
up a row opens in place to the open rows of its plans (`product-plan.tsx`, kept in `?open=`), on a tablet the same click
opens them in a peek (`?peek=plans/<projects>`), and on a phone it opens Work filtered to the product's projects.
At the desk a heatmap of planned ships by product and day (`week-grid.tsx`) stands last beside the board.
Beside it from a wide page are three short lists (`next.tsx`, `to-plan.tsx`, `open-for-you.tsx`, their words in
`src/lib/next-page.ts`, screen plan `docs/design/next-for-you.md`): Next for you (`needs.next`), To plan (the roadmap's
`toPlan`, so it follows the board's 60 s pace) and Open for you.
It lists no Issues but the planned completions of its Done block: a state's line, an exception and an oldest-wait row open Work filtered, and an old `?show=`, `?state=`,
`?project=` or `?origin=` link on `/` redirects there (`routes/index.tsx`, `LEGACY_FILTERS` in `src/lib/work.ts`).

- **Four states, not the three counts.** Running, Waiting, Ready and Held come from `GET /v1/pulse` and exclude each other
  (`docs/language.md` "Where work stands"). The bar's legend counts them and the line under it opens `/work?state=<state>`.
- **Oldest waits.** Three rows; the Issues a drain holds are one row per project, with the command that ends it and
  "set by no one on record" when nobody is.
- **Time chart** (`time-chart.tsx`): `?series=shipped|running|waiting|notStarted`, window `?w.trend.window=24h|7d|30d`,
  `[` and `]` step it. Running, Waiting and Not started are peak and average per hour (per day at 30 d) from
  `GET /v1/flow/trend`; Shipped is closed done per hour or per day from `/v1/flow`. Its code is a chunk of its own.
- **Night** (`night.tsx`): shown on a device's first visit between 05:00 and noon, for 30 minutes.
- **Phone** (`phone.tsx`): five tiles under the flow line, each a sheet holding the desk's card.

**The page never scrolls sideways.** The Shell's `main` clips the x axis (`overflow-x-hidden`), a table too wide for the screen scrolls inside its own container, and text that cannot break wraps anywhere. `tests/e2e/flow.e2e.ts` asserts it at the four sizes (1800x1200, 1280x800, 900x1200, 390x844), also with long titles.

## Needs you

`/needs-you` opens with the **Since you were here** band, then the checkpoints. The band is `GET /v1/since`: one figure and
label per category (Shipped and verified, Regressed, Dropped, Turned away, New Issues
with its by-origin words, Incidents), a quiet figure when a category is empty, the newest three items of each as compact `SinceRow`s (an
icon for what happened, the number, the title clamped to one line, the project, the age; no card) and a Fold for the rest
the server sent. A row is a button: hovering it, focusing it with the keyboard or tapping it opens a popover to its side
with the full title, what happened, the outcome and the links (the Issue, and for shipped and regressed ones its
verification evidence). When every count is zero it is
one line ("Nothing changed since 09:12"). The categories, labels, tones and words are pure logic in `src/lib/since.ts`.
**The visit marker** lives on the server and no read moves it: the band reads `GET /v1/since` (from the stored start), and the owner's `POST /v1/since/visit` is what moves it (a new visit starts after 30
quiet minutes; inside a visit the band stays). The band posts it once when the tab is visible and he touched it (pointerdown, keydown, wheel or touchmove: a `scroll` event also fires for a programmatic scroll) in the last 120 seconds, at most once per 30 minutes per tab, never on focus alone and never from a poll; no other screen posts. The query (`['since']`)
never polls, is never refetched by the stream and never enters the persisted snapshot, and it loads when the screen opens and when the window gets focus, and only while the tab is on screen (a hidden tab that reloads after a deploy waits until it is shown). The mark's answer (the band of the new visit) replaces the query's data. A
loading band is a skeleton of its height, and an error leaves the band out while the checkpoints show.

The list has three groups. **Yours** is the Decisions, Reviews, Gates and Errands: `counts.yours`, the one number of the rail's badge, the section bar, the header, the view link and the page note, and the Herdr bar's. **Intake** follows under its own
heading with its own count: quarantined signals and long waits. **Set by you** (`components/needs/set-by-you.tsx`) ends the
page: each project whose queue switch is not run and each Issue he paused, one line each with since when; it is not
counted, a kind filter hides it and a project filter narrows it. Within a group the items are grouped by kind (each heading
with its count and an InfoHint). Every
card leads with its project, a chip that opens `/projects/<repo>` (the word "App feedback" when it names none), then the
title, the age in the verb of its kind (open, raised, received; the absolute time on hover), a Stale lozenge, and the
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

`/work` (`routes/work.tsx`) is the one place that lists Issues: the open ones from `GET /v1/flow`, as a **list** (basalt-ui's
`DataTable`), a **board** by state or the **chain**, picked by `as=`. The address holds the filters by column name
(`?state=ready&reason=tests&project=argo`, `src/lib/work-url.ts`); saved views and the table's own layout stay on the
device. States and reasons are the Pulse's (`pulseStateOf`, `pulseReasonOf` in the contract, `src/lib/work.ts`); what
closed in the last day is listed once the state filter asks. Above the views, factory-wide, one cell per state, what holds
the Ready work, whether it lasts and what the Pulse calls stuck (`components/work/summary.tsx`; those three lines are
left out when no Issue is open). `DESIGN.md` "The screens" holds the design.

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
days (at least 7 days), day ticks up to 14 days and Monday ticks after, in mono, a "Now" mark at the left. Each row has a chip
(title, project, date, "in 6 days"); a chip that would cover a later date's dot sits above that chip, so every dot's stem reaches its own chip; tick labels thin out to every nth when they would touch, and the first one is left out when it would touch "Now"; a row whose date has passed and is still not filed
is pinned at Now as "due"; a row past the horizon is in the "Later" cell at the right end with its date. The picture is
`aria-hidden`; a visually hidden table lists the same rows for a screen reader. Below the regular width the band is a list of the same chips.
`tests/e2e/chain.e2e.ts` compares the page with the API on a seeded chain across two projects (`seed-chain.ts`, whose plan dates
are computed from the seed time).

## Capacity

`/capacity` (`routes/capacity.tsx`, `components/capacity/`, the words in `lib/capacity.ts` and `lib/accounts.ts`) answers
what holds the factory back and what is left; `/throughput` and `/accounts` redirect to it. It reads `GET /v1/machines`,
`/v1/pulse`, `/v1/throughput`, `/v1/accounts` and the series reads and holds no rule: every verdict is the server's or
`packages/accounts`'. The URL holds the window (`?hours=`), the lane (`?lane=`) and the open account (`?account=`). The
four intents (Fill first, Hold for a model, Pause, Back to normal) are `POST` and `DELETE /v1/accounts/:id/mode`, two
of the listener's seventeen verbs. The page's layout is in `DESIGN.md` and its plan in `docs/design/capacity.md`.

## Targets

`/targets` (`routes/targets.tsx`; `/improve` redirects to it) fills the content area (`Page fluid`). The page is ordered by what needs attention: kit `StatCard`s, one per KPI of `docs/product.md` (the `KPI_KEYS` in `packages/contract`, ordered by `KPI_ORDER`), in one band **KPIs** with "N of M targets met" beside it, sorted by `groupKpis`: off target first, then those with no target yet, on target and not measured. A KPI card's header is an icon,
the label, an ⓘ and "Last 7 days against the 7 before"; its figure is `formatKpi`; its pill is the change against
`history[length - 2]` in the unit's words, toned by the target (higher is better for `at_least`, lower for `at_most`, toward
the range for `between`, neutral for a trend or no target); its sub line is the distance to the target in words, or for a KPI with no target yet its `targetSource` (why there is none and when one is due); its ⓘ holds the glossary word, one plain sentence (`MEANING`: what the figure is and which way is good), what is counted, the parts of a breakdown and the figures read beside it; its
chart is the windows of `Kpi.history` (up to six, none before the counting epoch) as a `Sparkline` with the target dashed (two lines for a range), the line broken
at a window with nothing counted; its footer is Target and Counted (a rate names its absolute count first, "58 / 1263", and the ⓘ says it in words). A KPI
with no figure (`measured` false: nothing counted in the window, fewer than three samples under a share or a duration, or the source is not there) shows "Not measured", no chart, and
says why in the sub line (`Kpi.reason`); it is never a zero. The ⓘ words are the KPI's `definition`, one entry per part (`Kpi.parts`: queued time by reason, time by state, regressions by cause) in the KPI's unit, then the figures read beside it (`Kpi.beside`: the asks, the Spec rate, the working share, the dollars per Issue), each in its own unit. Friction is a ranked list of the kinds that counted anything, most first: the top five in words with a bar, the count and the change against the window just before (`FrictionCount.previous`), the rest in a `Fold`. "Finders" follows (a row per finder: its status, the figure it is judged by, the days until the figure is read again, its Issues, how many moved of those measured, flat, worse, unmeasured, and the list dollars of its Issues; `/v1/finders`), then "Judges checked against what happened" (per judge the answers of the window, how many stood, were too early to say or did not stand, the share and the three newest that did not; `/v1/judgments`), then the muted finders (the quiet ones of the same read, with the reason). Capacity (Issues closed, the load ceiling, the test slot wait, the steps by peak memory, the edges) is on Capacity, from `/v1/capacity-loop`. Every other number comes from `/v1/kpis`, `/v1/seats` (By seat, the light seat's delivery, Reviewers); the page only subtracts. The
words and the arithmetic are `src/lib/improve.ts`, unit-tested in `test/improve.test.ts`; `tests/e2e/improve.e2e.ts` compares
every card with the API at 7 and 30 days.

## Build

```
bun install                              # at the repo root
bun run --cwd apps/console build         # vite build into apps/console/dist, then tsc
bun run --cwd apps/console typecheck     # the same: the router plugin writes the route tree before tsc reads it
bun test ./apps/console
```

`src/routeTree.gen.ts` is generated by the router plugin and committed (excluded from oxfmt and oxlint). The PWA icons in
`public/icons/` are committed; the sources and the native app icons are in `docs/brand/`.

## The contract with the server

The server's second listener serves `apps/console/dist` as static files and forwards `GET /health` and `GET /v1/*` to the
API with the owner token (a write gets it only through the tailnet's proxy, `docs/operations.md` "The Console listener"); an extension-less path falls back to `index.html`. So the app calls same-origin `/v1/...`, with no
auth header and no base URL, and every response is parsed with the schema from `@software-factory/contract`. The service
worker never caches `/v1`: the last snapshot lives in the Query persister (`localStorage`, key `console-snapshot`, 7 days,
invalidated by the build id; artifact and Issue detail queries stay out of it, being large). The listener forwards exactly seventeen writes, the owner's answers, his read marks on an artifact and a collection, his visit mark, a collection's pin and unpin and an account's mode set and clear (a Decision's answer, an
artifact's verdict, a comment and the edit or deletion of one, an Errand done, an Errand approved, a quarantined signal promoted or dismissed with a reason); the app posts JSON to them same-origin, and
`/checkpoints/<id>` (the link of the owner's pages) redirects to `/needs-you?item=<id>`. `GET /v1/stream` (server-sent events) is read by basalt-ui's `createChannel` and bound to the cache by
`bindInvalidation` (`src/lib/live.ts`): a change refetches the `pushed` queries it can alter (`affected` in
`src/lib/policy.ts`: a frame's `kind`, `ref` and `detail` name them; a frame that does not parse, or has an unknown kind,
alters every one). The account and machine readings, the host history, the visit band and a project setup are not pushed.
A new stream-fed query takes `streamFed`, `streamFedUnlessMissing`, `streamInvalidated` or `debounced`, and its root a
row in `policy.ts`. While the stream is not open the stream-fed queries poll every 15 s and the header says `Polling`, and
while it is open they still poll once a minute. A `debounced` one (the roadmap, which reads every Issue and plan) is
refetched by no change: it is read every 60 s, stream open or not, and after a gap in the stream. The channel replaces a connection that stayed silent for 45 s (the keepalive
comes every 15 s: a half-open socket, or a machine that slept) and starts over on a 410. The listener marks every API answer `no-store`,
and the app fetches with `cache: 'no-store'`. A restored snapshot is a first paint only: restoring it refetches everything.

## Staying current

`src/lib/update.ts` owns the service worker registration. The worker takes over by itself (`skipWaiting` and `clientsClaim`
in `vite.config.ts`: with `injectRegister: false` the PWA plugin does not default them, and a new worker then waits for ever
behind the one that controls the open window, which was the hard reloads). A long-lived tab or installed app asks for a new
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

The rail's build block says what the window runs: the build's age, with `, updating` while a new build is on its way in.
A build that has not taken for two minutes (`UPDATE_STUCK_MS`, a draft or a focused field held the reload) shows a notice
above the screen with one button, `Update now`, which forgets the worker and its caches and loads the page from the network
(`updateNow`). A read is stale when its data is older than its poll interval and 15 s (`staleReads`,
`src/lib/freshness.ts`; the interval is the observer's `refetchInterval`): a notice above the screen says how old it is,
the screen's own read first, else one the frame draws. `tests/e2e/update.e2e.ts` swaps the build under an open page (`tests/e2e/build-swap.ts`) and sees the
new build id without a reload by hand.

## Speed

Every screen renders a skeleton at its final height while its first read loads (`src/components/skeletons.tsx`). A link to
an Issue or an artifact warms the read and the chunk on hover and focus: the two routes have a loader that starts the query
(`prefetchDetail`, `PREFETCH_STALE_MS`, 30 s) without waiting for it, which the router's intent preload runs, and a Needs-you
card does the same for its review's artifact and its Decision. The palette's two lists (550 KB at 500 Issues) are fetched when
the page is idle (`prefetchPalette`) and watched only while the palette is open; Needs you reads the open Issues' cards for
titles. `tests/e2e/speed.e2e.ts` holds the skeleton, the update and the hover guarantees and shoots every skeleton.

The stream does not invalidate everything. Changes that arrive within 250 ms of each other (at most 1 s after the first of a
burst) invalidate, once, the lists and the pages they can alter; the aggregates (on `/targets`: KPIs, friction, finding
classes; on the Pulse: the time chart) wait for a 2 s pause (at most 10 s). Accounts and machine are not in the stream and only poll. The
first `hello` of a page joins the boot's requests (`cancelRefetch: false`) instead of cancelling and repeating them. Chunks:
the entry holds the shell and the screens that are small, with their libraries (TanStack, Base UI) in a `vendor` chunk loaded
beside it; basalt-ui's scripts are a `basalt` chunk (with them the entry passed the precache limit); the zod schemas are a `zod` chunk loaded first (it sets zod's jitless mode before any schema is built, see `src/lib/zod-csp.ts`); `ChainView` (`/work`, itself a split route), the Markdown renderer
(`/artifacts`) and the command palette (cmdk, loaded when it is first opened) are their own chunks, all precached by the
service worker. A list is virtualised only where it can grow to hundreds (none today); the lists hold a handful of rows.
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
hosts. Any other image, or one that fails (an expired presigned link), shows a dashed "picture not shown" block with the alt text and the reason; `factory artifact submit` and `revise` refuse such a picture up front (an HTML artifact's `<img>` must be a `data:` URL). A lead links shots from a listed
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
all a comment made without them gets.

**Comments on pictures.** A picture is commented like a passage, with an `image` anchor in place of the quote: its place among the
document's pictures (the lightbox's list), the hash of its `src` as written (`srcHash` in `packages/contract/src/image-anchor.ts`,
FNV-1a, eight hex digits), its caption or alt text, and optionally a spot on it (`x`, `y`, 0..1). The API derives the quote
from it (`Image 2: Queue screen · spot 42% / 63%`), so the lead reads and answers it as any comment. A later revision finds the
picture by the same hash, else the same label, else (only for a picture that had neither) its place (`resolveImage`, mirrored
between `image:begin` and `image:end` in `frame/lightbox.js`, both run by `test/image-anchor.test.ts`); a replaced picture goes
"Unanchored" rather than moving its comment onto another one. The server sorts Anchored from Unanchored by reading the
pictures from the source text (`imageRefs`), which cannot see sizes or links, so it is approximate; the frame and the page place
the marker exactly. In an HTML artifact the lightbox script, once the page has sent `factory.images`, shows a comment button on a
hovered or focused picture (`C` on a focused one), a count badge on a commented one, and in the viewer a "Comment" and a "Mark a
spot" button (the next click drops a pin), numbered pins and the picture's comments in a side list; it posts
`factory.image` (open the comment box here) and `factory.image-open` (a badge or pin was clicked) and takes
`factory.image-focus` (a card was clicked: scroll to the picture, or open the viewer with its pin when it marks a spot). All of it
is built outside `<body>`, so the annotator's text index is untouched. A Markdown image has the same button and badge
(whole-picture comments only: Markdown has no viewer, so no spot); a card in the Comments pane shows the picture's thumbnail
where the page can load it (`pictureSources`).

**Reviewing** (`lib/review.ts`, `components/artifact-comments.tsx`, `artifact-toc.tsx`). A comment, an edit and a delete show
at once and are sent in the background: each write is kept in local state, marked "Sending", until the server has answered and
the artifact has been read back; a failed one stays on its card with the error, Retry and Discard (Undo, Keep), the text never
lost. A click on a highlighted passage (Markdown directly; the frame posts `factory.open` with the quote) opens its card in
edit mode when the comment is the owner's and scrolls the card into view; a click on a card scrolls the document to its passage.
The sidebar lists the comments of the revision shown; the rest fold under "Previous revision (N)" (or "Later revision"), each
marked "carried" (its quote is still in the text, still highlighted) or "resolved by revision". A card leaves the document's own
name off its heading path. Links: `#anchor` scrolls inside the document, an `http(s)` link opens a new tab (the frame posts
`factory.link`; the page opens it with `noopener`), a link to an Issue or an artifact opens that page, anything else is plain
text with its target in the tooltip. The table of contents is the document's headings (the frame posts `factory.headings`
and `factory.section`, and takes `factory.goto`): where Reading's pane is 1100 px or wider the contents are a pane between the document and the
comments, the section in view marked as the document scrolls (the last headings at the end of the document count as in view);
narrower, a collapsible "Contents" bar under the header. The owner gives one of three verdicts: Looks good (with an optional note; the lead applies the note and every open comment),
Changes (needs a note) and No longer applies. Each verdict button carries its consequence (`VERDICT_CONSEQUENCES`) in a tooltip and as its
accessible description (`VerdictButton`); nothing is printed under the buttons. The API and the CLI still accept `with_notes`
and store it as `looks_good`.

## The Issue page

`/issues/<n>` (the Issue's number; the API takes `12` or `issue_12`) reads `GET /v1/issues/:id` and `GET /v1/chain`, nothing
else. A header (kind, state, project chip, title, summary, the owner's next moves as links, the facts), then, where the page's
own column is 50 rem or wider (a container query), two columns: tabs on the left and an aside on the right (Properties; the Chain
around this Issue, Waits on and Blocks); narrower, the aside stacks under the tabs. The tab is the URL's `?tab=activity|evidence|checkpoints` (the overview is the bare
address; history is replaced, not pushed). Overview: what it is, a StatCard row (active time, turns, tokens out, cache read
share; bars per attempt from two attempts), the attempts, and how it was filed and amended (`triage`). Activity: the event
log in words as a StepRail per attempt. Evidence: each ship with its commits, review, acceptance, watch and verify runs, then
the evidence. Checkpoints: Decisions with their options, artifacts, the notes you sent; the tab shows how many wait on you.
The pure model (tabs, groups, series, chain links, tones) is `src/lib/issue-page.ts`. Every figure is the API's, only
phrased; no id is on screen. A Needs you card and a Pulse row link to it. It is read-only on purpose: the listener forwards
seventeen verbs (ten answers, two read marks, the visit mark, pin and unpin, an account's mode) and none of them is a note or a cancel, and the Console never cancels an Issue or starts a session. An open
Decision links to `/needs-you?item=<id>`, an artifact to `/artifacts/<id>`, where the answer is given.
`tests/e2e/issue.e2e.ts` compares the page's numbers with the API's.

## Kit

`src/components/kit/` holds the Console's own components (StatCard, Lozenge, KindBadge,
Section and Fold, StepRail, MeterBar, MiniBars and TimeChart (`kit/time-chart.tsx`, basalt-ui `Lines` with a reference line), InfoHint, EmptyState, Skeleton), each on Basalt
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
