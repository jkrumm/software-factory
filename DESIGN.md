# Software Factory Console — Design

> The basalt-ui record of this repo's one UI, the Console in `apps/console`: its identity, its series colors and the
> narrow deltas on the shipped law. The screens, the frame and the 1800 by 1200 bar are the Console's own brief,
> `apps/console/DESIGN.md`; read it before you design a screen. The law is the `basalt-*` rules the `AGENTS.md` block lists.
> This file sits at the repo root because `basalt-ui doctor` reads it there.

## Identity

The Console inherits the basalt-ui identity. Every color is derived by `basalt-ui tokens:css` from the flags recorded in
`.basalt/manifest.json`, so this region names no value.

- **Accent hue:** the stock blue (one accent, spent where a decision turns on it).
- **Palette flags:** `--surfaces deep`: in dark, frame, page, wells and cards are four distinct near-black steps; light is the bright set, unchanged; only dark takes the deep values.
- **Density:** the `normal` default.

## Direction

The place where one developer sees what needs him, what his agents are doing, and how well his factory works. Exact,
watchful, unhurried: a plant's control room on a night shift, instrument panels and status lamps, graphite chrome with
color only where a state is live. The signature is the status lamp, a small dot lit only for something live, steady and
never pulsing. The owner judges every screen at 1800 by 1200 first, then 1280 by 800 and a phone.

## Series

The color of a metric is authored once, as a `{ light, dark }` pair under `series.console.<key>` in
`apps/console/src/basalt.tokens.ts`. A color follows the entity, never its rank: slot 1 is the same wherever it appears,
so a filter never repaints the survivors. Slot 9, the quiet "Other", is `--basalt-ink-muted` and has no pair.

| Series | Key | Why it earned a hue |
| ------ | --- | ------------------- |
| Bars | `console.bar` | Every bar that names no kind is grey: grey is normal |
| Lamp and amber | `console.lamp`, `console.amber` | The green dot of something at work; the amber of what is stuck |
| Outlines and checks | `console.cannot`, `console.press` | The outline of "cannot yet"; the grey of checks and of going live in a way bar |
| Slots 1 to 8 | `s1` to `s8` | The parts of one total that a reader must tell apart: the named kinds of a total in a hand-drawn mark; `s1` is also the first series of a time chart (Peak on the Overview trend, CPU busy and swap on Capacity). Every chart that uses slots 2 to 5 carries a legend with totals and a table, since their light pairs sit under 3:1 on the page |
| Reference rule | `console.rule` | A chart's own reference line (now, a reset): ink, not a series |
| Waiting and working | `way.waits`, `way.works` | The waited and the worked share of one item: two greys, each reading apart from the other in both schemes |
| Limits | `limit.mini`, `limit.memory`, `limit.accounts`, `limit.places`, `limit.merge`, `limit.ci`, `limit.pace`, `limit.rest` | What held an hour back, in the band under the clock and the limit's room only. One color per limit, the same in light and dark and on every page; the words in a stretch are dark |

## Deviations

- Artifact templates (`apps/console/templates/artifact.html`, `plan-page.html`) keep basalt-ui's default surface set in both schemes: their light block must not move with the Console's dark, and the frame paints their page near-black in dark while their own cards keep the default dark grey. A one-line change (`--surfaces deep` in `apps/console/scripts/templates.ts`) if the owner wants them deep.
- Primary actions take the brand fill, not graphite — the Console spends its one accent on what the owner can decide, and the Needs-you screen is built around that.
- Tailwind's breakpoint, radius and shadow scale names come from `basalt-ui/bridge.css`, which `apps/console/src/styles/index.css` imports — its classes predate basalt-ui 3 and are replaced screen by screen as the shipped parts are adopted; the file carries the lint waivers with that reason.
- Headings stay in the body face, not the heading face — the screens the owner approved were built that way, and he has not seen the heading face on them.
- Charts and cards of the kit (`apps/console/src/components/kit`) stay hand-drawn until each is replaced by its `basalt-ui/cards` or `basalt-ui/charts` counterpart — a swap changes the look the owner approved, so each one lands with its before and after at 1800 by 1200.
- Time windows of a chart are hourly up to a week and daily beyond — a day of seven buckets hides the shape of a lead's day, and the owner reads that shape.
- Every number and every domain word carries a hint from one source (`docs/language.md`), and a figure nobody counted reads as a dash with its reason, never zero — the owner reads figures without the code beside him.
