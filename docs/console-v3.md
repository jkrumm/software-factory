# Console on basalt-ui 3.x

The brief every `console-v3-*` row of docs/plan.yaml reads first. Written 2026-12-04 from the owner's direction and the filer's audit; a row's own facts name its screen.

## Why

Owner, 2026-12-04: "the console for the software factory needs a whole holistic [rewrite] … what is up with software factory and its user experience rewrite with basalt-ui 3 and how we support it best in basalt-ui concepts."

Where it stood: the Console pinned basalt-ui 3.2.0, but the move was five mechanical Issues (1802's split: 4452, 4453 and 4455 done; 4451 primitives; 4456 lint guard). The UX was never rebuilt on basalt's concepts:

- its own shell (`components/shell.tsx`, `sidebar.tsx`) and PageHeader (`components/page.tsx:12`, a raw h1);
- raw tables (`routes/improve.tsx:463`, `routes/throughput.tsx:457-911`, `components/flow/issue-table.tsx:32`, `components/project/table.tsx:393`);
- a local kit whose `components/kit/README.md:19-24` lists gaps that basalt-ui 3.1.0 already closed (7 of 8);
- 1,585 baselined lint findings (`.basalt/baseline.json`);
- the main checkout's `apps/console/node_modules` still held basalt-ui 2.29.0.

## How

- Before a screen, read `apps/console/DESIGN.md` (the owner's decisions) and the placed basalt guidance. A change to one of his decisions is his: raise it as a Decision with before and after at 1800x1200.
- `basalt-ui docs <Name>` prints a part's doc and `basalt-ui parts --json` lists the parts; run both from `apps/console`.
- Screenshots:
  - On a clean master, run `bun run --cwd apps/console build`, then `factory slot run -- bunx --bun playwright test -c tests/e2e/playwright.config.ts screenshots-desktop-xl`, and copy `tests/e2e/out/screenshots` to a before directory.
  - Repeat on your branch and compare pair by pair. List every visible change in the ship note with its reason.
- Do not start a dev server. Run `make check-fast` before the first push; CI runs the rest.

## Decided

- **A rebuild on basalt-ui's concepts, not a restyle:** AppShell, Page, the page archetypes and blocks, DataTable, QueryState and the shipped kit parts. Owner, 2026-12-04: "holistic".
- **These stay:** the behaviour, the `/v1` contract and its zod schemas, the live EventSource path, the Playwright suite and its screenshot names, the tokens, lint and copy gates, and the Make targets.
- **Never a local copy of a shipped part, and never an edit under node_modules.** A gap goes upstream (`factory issue new --repo basalt-ui`, with a repro). Meanwhile the screen keeps the nearest shipped part, or its current code, recorded with a waiver whose reason names that Issue. Basalt-ui grows with its apps (owner's posture).
- **Gaps the audit suspects.** Verify each before filing:
  - grouped rows in DataTable (`components/project/table.tsx:401`);
  - passage-anchored comments (`artifact-comments.tsx`);
  - an artifact frame lightbox (`public/frame/lightbox.js`);
  - a deferred service-worker reload policy (`lib/update.ts`);
  - an EventSource transport recipe (`lib/live.ts`);
  - rolling numbers (`DESIGN.md:48`);
  - MiniBars at phone width.
- **Issue 4456 is superseded by `console-v3-guard`.** Clearing findings in files the screen rows rewrite is wasted work.

## Out of scope for every row

Other screens are their own rows. The lint guard is `console-v3-guard`, and the owner's look is `console-v3-review`.
