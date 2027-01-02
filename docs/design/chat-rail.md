# Chats in the rail

His chats in the rail of every page, on `/chats`, and later on a product's page.

- Surface: the rail below the places (`components/rail.tsx`, `lib/rail-list.ts`), two list blocks, "Chats" (Just talk) and "Products"; 280 px. `/chats` lists every chat. The phone has no rail: its bar is Overview, Yours, the middle act, Chats, Find.
- Question: what came back, what works, and where do I go.
- Answer at rest: one title a line, a sign for its state, when at the right end.
- Rows: under "Just talk" at most five talks (`isTalk`: no product, no new product), and beyond them every one that ended by itself and is not put away, and "n earlier", which counts the other talks of `/chats/talk` and leads there; then each product with an agent at work in the last six hours, an open chat or a pin, under it its listed chats, and "Several products" for the chats over several (no plus), the groups with a listed chat first and the others (a head alone) after them, each alphabetical; then All chats and Ended agents.
- Listed: asks, stuck, at work, waits, new, pinned, on screen, or written in or opened within 24 hours. A chat that ended by itself is also listed, read or not, until he puts it away: the check where its sign stands is a button (by keyboard, Left from the row), and "Put away" stands in its menu. A row may appear at any time and leaves only when he changes the page, except one he put away, which is gone at once.
- Reference: none; the plan and its count are in the row's facts.
- Marks: a broken product is marked once, at its head.
- A title holds one line; 24 characters are never cut.

A row is basalt-ui's dense row (28 px by mouse, 44 by touch). Its facts show on hover, on focus and at the top of its menu: title, sentence, plan, model; a product's: its sentence, at work, queued, shipped in 24 hours, its agents. It carries the chat's acts (`lib/acts.ts`): right click, long press, Shift F10 and "...". A head has a plus (a new chat for it) and a product head a number (its agents at work) that opens its Work; its menu is the product's (`components/acts/host.tsx`), "New chat for it" first. "Just talk" is its own head: it opens the page of the talks, its plus begins one, and its menu has New chat first. Folded to icons, each block is one icon with the number of chats in it.

| State | Sign | Right end |
|-|-|-|
| A question, stuck | asks, stuck | minutes or hours; blue for a question |
| An agent works | at work | nothing |
| Waits | waits | minutes or hours |
| New for him | new, title bold | minutes, hours or the day |
| Read | quiet | the same |
| Ended | ended | the same |

## All chats (`/chats`)

- Question: where does every chat stand.
- Answer at rest: the head sentence says who asks and who works; one line under it counts the rest.
- Rows: every chat of the last year, in the groups Asks you (a held message too), At work, Waits, Quiet (one that came back too), Ended; the newest first. Six ended ones stand, the rest is a number that opens.
- A row (`components/talk/chats-list.tsx`, basalt-ui's `RowList`): a dot, the title, the line of the rail (cut by the width of its column; the server sends up to 240 characters, so the rail's facts on hover and a product's chat rows, still two lines, show more of it too), the product, the model, the time. Under it one plan and "n of m shipped", as its cells up to 40 changes and above that as one bar of at most 640 px with the parts in the cells' order and looks (hover and a right click name a part's count): of those with a step to build the newest at work, else the newest; then what the finished ones built and how many more are open.
- Tool row: All, Open, Ended; "Find a word" (title, line, product, and every message and note through `GET /v1/threads/search`); Product. All three are the address.
- An ended chat's row has no cells and no model, as the drawing has none: it says what came out. One not yet put away carries the same check at its left, as the phone has no rail.
- The words budget of `clear.md` (half of the page before) is not held here: the page lists every chat, where the old one listed the few in the rail and the ended ones.
- `?new=true` and `?for=<product>` are the start: the box, and three of the rail's chats that have not ended.
- A row holds its place while a mouse is over the list. It takes the chat's acts as a rail row does; A talk takes the same acts as any chat. Arrows move between rows.
- Phone: the other places as a grid on top, "New chat" at the head; the rail's groups instead of the states, one line a row, and under a chat that asks him its question in two lines at most (one longer than that ends in "…").

The cells stand under the row's line and not in a column of their own: `RowList`'s chart slot is a box 20 px high and at most 96 px wide.

## Shot rounds

- 2026-12-27 seeded: detect 100 (P0 0, P1 0); reviewer findings (P1 4)
