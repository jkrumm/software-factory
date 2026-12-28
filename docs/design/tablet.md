# The tablet

**Who and question.** The owner on a Lenovo Tab M11, by touch: does every page work lying (1280x800) and standing (800x1280) under a thumb? The size and the places are `apps/console/DESIGN.md` "Tablet".

**What holds it.** `tests/e2e/phone-fit-tablet-lying.e2e.ts` and `phone-fit-tablet-standing.e2e.ts`: at both sizes, on a coarse pointer, nothing reaches past the right edge, and every control of the places that stay answers over 44 px and is never drawn only on hover. `tests/e2e/talk.e2e.ts`: turning keeps the chat, the place read and the words typed. The check of a control is `tests/e2e/touch.ts`.

**Lying** (the desk's frame): the open rail, talk and side panel beside each other. **Standing** (the phone's frame): the section bar, one column, Talk and Plan as tabs. The screen keyboard shrinks the layout (`interactive-widget=resizes-content`), so the writing box stands above it on Android.

**Sizing.** A link of the Console gets its height (`pointer-coarse:min-h-11`); a basalt `Button` gets the library's overlay (`data-basalt-hit`), with row pitch so two overlays never meet. No `data-basalt-hit-scope` on a large home: it sets `position: relative` on every link and shrinks a link stretched over its row to its words.

**The library's, filed there.** Rail rows, the rail's fold button, tabs, the page bar's filters, the info hint, inputs, table rows and heads keep basalt-ui's heights; the rail does not open over the page at 1280. The exemption list is `LIBRARY` in `tests/e2e/touch.ts`: a part leaves it when basalt-ui draws it at 44 px.

## Review

2026-12-27, basalt-design-reviewer on both sizes of every scene by eye (no `metrics.json`): one P1 (standing, the document list took half the screen), fixed; then `Stop: yes`. Open: P2 the plan graph's text is small standing and the library's hint says "Point at a node"; P2 a focused New chat box hides the section bar; three P3.

