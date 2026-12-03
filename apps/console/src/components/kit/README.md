# Kit

The Console's components, each depending only on Basalt tokens (`--basalt-*` through the bridge in `src/styles/index.css`),
`cn()`, Phosphor icons and Base UI or `components/ui/` primitives, so they can move to basalt-ui; `MeterBar` alone also
renders basalt-ui's `Meter`. One file per component;
`index.ts` is the barrel; `fixtures.ts` is the data `/kit` shows them on. The anatomy and the rules are `DESIGN.md`.

- **On basalt-ui's parts:** `Lozenge` and `KindBadge` (`ui/badge`), `Fold` (`ui/collapsible`), `Skeleton` (`ui/skeleton`):
  each keeps only the Console's rule. `Section`, `EmptyState`, `PropertyList`, `MenuButton`, `CardLink`, `IssueCard`,
  `IssueRow` and `SinceRow` stay the Console's own: the shipped parts do not carry their anatomy (`DESIGN.md`).
- **Tone** is chosen by the caller or by an explicit map (`LOZENGE_TONES`), never derived from a word. A tone paints a
  tint, an icon or a mark; text beside a chart stays in the text tokens.
- **Charts** (`Sparkline`, `MiniBars`) are hand-drawn SVG with no animation, a tooltip on hover and on keyboard focus (arrow keys,
  Home, End), and the numbers as an accessible name plus a visually hidden table. Their colours are the semantic tones
  (accent, good, warn, bad, the quiet line), not a categorical palette, so the `dataviz` skill's palette validator does
  not apply: each chart holds one series and carries no legend.
- **Meters are basalt-ui's**: `Meter` from `basalt-ui/ui/meter` (`layout="inline"`, `tone={meterTone(share)}`: graphite,
  warn from 75 %, bad from 90 %; `meterPercent` writes its readout). **`MeterBar`** is the Console's bar alone on that
  Meter, for a place that writes its own figure.
- **Why the rest is not basalt-ui's yet** (3.0.0): its `StatCard` has no room for a card's explanation or a second sub
  line and no reason on a footer dash; its `Sparkline` has no tone; its `MiniBars` draws nothing for a zero and
  overflows a phone past about 80 bars.
- **`Sparkline`** takes `(number | null)[]` (a `null` breaks the line, never a zero; the tooltip says `emptyText`) and a `target`
  that is a number (one dashed line) or `{min, max}` (two dashed lines and a faint band).
- **Trend and time charts** are basalt-ui's: `TimeChart` (`time-chart.tsx`) is `Lines` with an axis from zero, a reference
  line that is left off when far above the data, and a dot on the latest reading and on one between two gaps. It sits in a
  `ChartCard` (Overview trend, Throughput) or in the host popover, where one `useChartFocus` drives all three charts. Series
  colours are `SERIES` (`series.ts`), over `src/basalt.tokens.ts` (the dataviz skill's palette; slot 9 is the quiet
  ink-muted): a series keeps its colour whatever else is shown. `no-raw-colour.test.ts` lets that one file hold literals.
  `useCardChoice` is a card's own header choice, drawn by the card's `controls` slot.
- **In a table row** a chart is `Sparkline compact` (no gridlines, a thinner line, no Tab stop and no hidden table: the
  figure beside it and the row carry it) and **`SegmentBar`**, one thin horizontal bar of parts in their states' tones
  (`LOZENGE_TONES`) on a shared `scale`, so rows compare; its accessible name lists every part. **`Segments`** is the
  segmented control (pressed buttons, never links) the Projects toolbar uses.
- **StatCard `value: null`** is a figure nobody counted: an en dash in the figure, `valueNote` as its title, its screen-reader
  text and the sub line when there is no `sub`, and no delta pill. A footer pair takes `value: null` and `note` the same
  way. A zero is only ever a counted zero.
- **StatCard `delta`** may carry `tone` and `direction` when the sign does not say which way is good (a KPI's tone comes from
  its target). **`MenuPopover`** is the ⋯ button that opens a popover of words (Improve's "What is counted").
- **A card that is a link** puts the link on its title, stretched over the card, so a button inside (the three dots)
  never nests in an `<a>`. `href` makes an `<a>`; `as` takes a router link: `as={(p) => <Link to="/" {...p} />}`.
- **InfoHint** reads `src/lib/language.gen.ts`, generated from `docs/language.md` by `scripts/language.ts`.
- **StatCard** takes `hint` (top right corner) and a `hint` on a footer pair.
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
