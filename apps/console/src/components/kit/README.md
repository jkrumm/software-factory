# Kit

The Console's components, each depending only on Basalt tokens (`--basalt-*` through the bridge in `src/styles/index.css`),
`cn()`, Phosphor icons and basalt-ui's parts, Base UI or `components/ui/` primitives, so they can move to basalt-ui. One file per component;
`index.ts` is the barrel; `fixtures.ts` is the data `/kit` shows them on. The anatomy and the rules are `DESIGN.md`.

- **On basalt-ui's parts:** `Lozenge` and `KindBadge` (`ui/badge`), `Fold` (`ui/collapsible`), `Skeleton` (`ui/skeleton`),
  `EmptyState` (`page`): each keeps only the Console's rule. `Section`, `PropertyList`, `MenuButton`, `CardLink`, `IssueCard`,
  `IssueRow` and `SinceRow` stay the Console's own: the shipped parts do not carry their anatomy (`DESIGN.md`).
- **Tone** is chosen by the caller or by an explicit map (`LOZENGE_TONES`), never derived from a word. A tone paints a
  tint, an icon or a mark; text beside a chart stays in the text tokens.
- **`MiniBars`** is hand-drawn SVG with no animation, a tooltip on hover and on keyboard focus (arrow keys,
  Home, End), and the numbers as an accessible name plus a visually hidden table. A zero draws a mark. One series, so no legend.
- **Meters are basalt-ui's**: `Meter` from `basalt-ui/ui/meter` (`layout="inline"`, `tone={meterTone(share)}`: graphite,
  warn from 75 %, bad from 90 %; `meterPercent` writes its readout). **`MeterBar`** is the Console's bar alone on that
  Meter, for a place that writes its own figure.
- **Cards and sparklines are basalt-ui's** (`basalt-ui/cards`, `basalt-ui/charts`). A sparkline is rendered straight from
  `Sparkline` with `sparkPoints` (`lib/spark.ts`); its line is graphite, a `null` breaks it, `reference` is a target or a range.
- **What basalt-ui 3.0 lacks** and the Console therefore keeps or does without: a heading, an explanation slot and menu
  words on `StatCard`, a reason on a footer dash, a link in its ⓘ (the language guide), a tone on `Sparkline`, a zero mark and a phone fit on `MiniBars`, a bar
  with no readout on `Meter`. Each is filed on basalt-ui; a part moves when it ships, never as a local copy.
- **Trend and time charts** are basalt-ui's: `TimeChart` (`time-chart.tsx`) is `Lines` with an axis from zero, a reference
  line that is left off when far above the data, and a dot on the latest reading and on one between two gaps. It sits in a
  `ChartCard` (Overview trend, Throughput) or in the host popover, where one `useChartFocus` drives all three charts. Series
  colours are `SERIES` (`series.ts`), over `src/basalt.tokens.ts` (the dataviz skill's palette; slot 9 is the quiet
  ink-muted): a series keeps its colour whatever else is shown. `no-raw-colour.test.ts` lets that one file hold literals.
  `useCardChoice` is a card's own header choice, drawn by the card's `controls` slot.
- **In a table row** a chart is basalt-ui's `Sparkline` with no `axisLabels` (an image, no Tab stop) and **`SegmentBar`**,
  one thin horizontal bar of parts in their states' tones (`LOZENGE_TONES`) on a shared `scale`, so rows compare; its
  accessible name lists every part. **`Segments`** is the segmented control (pressed buttons, never links) the Projects
  toolbar uses.
- **`StatCard`** (`stat-card.tsx`) feeds basalt-ui's card with the Console's figures: `hint` and `about` become its ⓘ,
  `delta` takes `higherIsBetter` or a `tone` (a KPI's tone comes from its target), and it adds the `h3` the card lacks.
  `value: null` is a figure nobody counted: a dash, no delta pill, `valueNote` as the sub line and in the ⓘ. A footer pair
  takes `value: null` with a `note`, or a `hint`; both words go to the ⓘ. A zero is only ever a counted zero.
- **A card that is a link**: `StatCard href={navTarget(linkOptions({ to }))}`. IssueCard and IssueRow put the link on
  their title, stretched over the card, so a button inside never nests in an `<a>` (`href`, or `as` for a router link).
- **InfoHint** reads `src/lib/language.gen.ts`, generated from `docs/language.md` by `scripts/language.ts`.
- **IssueCard** is a StatCard-shaped card: the shell holds the header (`KindIcon`, project chip, the `number` as `#657` in
  mono, the origin word, which Flow passes only when it is not You, the Lozenge) and the footer (reason, age in mono); the title sits alone in the inset body, 13 px
  clamped to 3 lines. It takes `compact` (2-line title, 1-line reason, for a fixed shorter card), `number` (none for a plan row), `since: null` for a card with no age (a plan row: none shown), `stateLabel` for the
  Lozenge's words, `reasonIcon` and `reasonTitle` where the reason line's icon or hover text is not the state's, and
  `projectAs`, a router link that turns the project chip into a link above the stretched card link.
- **SeatBadge** is the lead's seat as letters (`SH` is Sonnet at high effort; `XX` is max), solid when started, dashed and
  muted when planned, its words in the tooltip. IssueCard and IssueRow take it as `seat` (a `LeadSeat`) and place it after the
  number and before the state; a screen without those parts places it itself.
- **SinceRow** is a button that opens a Base UI popover to its side (`side`: `right`, or `bottom` on a phone) on hover, on
  keyboard focus (Escape closes it and the focus it gets back does not reopen it) and on a tap. Its `children` are the
  popover's links; it takes `outcome` (also the icon's accessible name), `happened`, `number` (none for a signal), and
  hides the project below a 20 rem row (a container query).
- **Peek** is a right-side panel positioned in its parent (`absolute inset-y-0 right-0`; the whole parent on a phone), not
  modal: no scrim, nothing inert. It takes `label`, `tag`, `onClose` and `page`, a render prop for the "Open full page"
  link (which carries `data-peek="off"`). Focus moves in on mount and back to the opener on unmount; Escape is the caller's.
