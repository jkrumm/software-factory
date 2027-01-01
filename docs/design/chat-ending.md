# A chat's menu and its ending

His chat page and the rows of the rail; `/chats` for the ended ones. Frame: `docs/design/chat-rail.md`.

- Question: what came of this talk, or, while it runs, what can he do with it.
- Answer at rest (an ended chat): three named lines as the last entry, "What it left" under them. A joined one: where it went on, as a link.
- Figures: none of its own; the card's are its own (`components/library/left-card.tsx`).
- The chat's acts are the shared list (`acts.md`): "..." in the header, right click or long press on a row. "Continue in its own chat" stands on each message of his, since it needs one.
- One that ended by itself stays in the rail until he puts it away (frame: `chat-rail.md`). His own End and a join count as put away. A check at the row's left waits for basalt-ui: its rail and list rows take no button before the title.
- He ended it with its question open: it stays in the list as asking for 14 days, says "Ended" in its head and offers an ended chat's acts.
- No question before an act: a toast says what happened, with Undo where the server takes it back (join within the hour, pin).
- Join and Move open a searchable list; a sheet on a phone.

## Rounds

- 2026-12-27: basalt-design-reviewer over 40 frames of a seeded Playwright script (no `metrics.json`, so `shot detect` cannot record it): no P1 open; P2 the "waits" line names no date, P3 three small ones.
