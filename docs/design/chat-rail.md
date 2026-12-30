# Chats in the rail

His chats under their products: in the rail of every page, on `/chats`, and later on a product's page.

- Surface: the rail below the places, block Products (`components/rail.tsx`, `lib/rail-list.ts`); `/chats` lists every chat. The phone has no rail: its bar is Overview, Yours, the middle act, Chats, Find.
- Question: what came back, what works, and where do I go.
- Answer at rest: one readable sentence a chat, a blue dot on what is new for him, a green one where an agent works.
- Rows: a product with an agent at work, an open chat or a pin; under it its chats that are new, at work or pinned.
- Measures: steps built of all, as the ring; when the state began, at the right end.
- Reference: the ring's full turn is every step of the chat's plans.
- Marks: an exception only. A broken product is marked once, at its name, with the word "broken".
- A title holds one line. The sentence takes two at most. Both cuts are meant.

In the rail: "Just talk" first (also chats over no product), products alphabetical, at most 15 chats in the whole rail and the rest a number that opens, "All chats" last. A quiet chat has no row there. On `/chats` only the chats the read marks `shown` stand, in its order, under their product, the open rest behind the product as a number that opens them in place; "Several products" last. A row holds its place while a mouse is over the list. A rail row carries the chat's acts (`lib/acts.ts`): right click, long press, Shift F10 and "...".

The ring is dotted where the chat has no plan; its arc is blue where the row's dot is.

| State of a row | Drawn |
|-|-|
| New for him, a question, stuck | blue dot, title bold |
| An agent works | green dot, "now" |
| Ended and unread | muted title, blue dot |
| Pinned | a pin |

Arrows move between rows on `/chats`; Esc closes the open quiet rows and then leaves the list.

## Shot rounds

- 2026-12-27 seeded: detect 100 (P0 0, P1 0); reviewer findings (P1 4)
