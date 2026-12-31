# The acts

Who: the owner, at a change, a chat, a product, a plan or a document, wherever its name stands. Question: what can I do with it?
Answer at rest: the menu itself, named by the thing, what it does above the ways to it.

Target: `clear.md` "The acts". Built for change, chat, the page of the talks, product, plan, document and matter; another kind joins `lib/acts.ts` with the page that builds it.

## Where the list stands

| Way in | Where |
|-|-|
| Right click, long press, Shift F10 | every link to `/issues/N`, `/chats/N`, `/chats/talk`, `/products/slug`, `/products/slug/plans/plan`, `/artifacts/id` |
| "..." | change page, chat head, product head, plan head, document head |
| Panel foot | a change in the peek: the first act that works is the button, the rest behind "..." |
| Find | first group while a thing is in view, then "Open again", "Go to" and "Do" at rest (`palette.md`) |
| Keys | on a link in focus: A ask, U build it next, S stop, B open beside a chat (change), N new chat (product) |

One handler on the document serves every link (`components/acts/host.tsx`), so a new list of rows has its menu without code.
Rows carry no "..." of their own. The handler takes the press before a list's or a table's own row menu, so a row of
either opens these acts, not only the ways to the thing.

## Each act

- A write the Console listener allows, with Undo in the toast where a way back exists; or a sentence to the thing's chat,
  marked with the chat sign, with Undo while it is unread.
- One that cannot be done now stays, grey, with its reason in at most eight words.
- At most seven lines, then More. Open, Copy link, then More: Open in new tab, Copy command.
- After an act every query is read again, so counts follow.
- A change also offers "Open beside a chat": the chat that ordered it, else an open talk, with the panel docked beside it.

A plan: Stop the plan or Go on (its pause, with Undo; none once every step shipped), Ask about it, Open and the copies.

## Not built yet

| Drawn | Why not |
|-|-|
| A change: "Start the check again" | the drawing's one proposal, for a stuck change in Find: not an act but a sentence to its agent, and the menu reads no "stuck" |
| Key letters in Find | basalt-ui's palette would bind a printed key for the whole page: it needs a part that only prints it |

## Stand-ins

- "Its plans" opens the product's Plans tab (`/products/<key>/plans`).
- "Pin" keeps the product's name in the rail, with a pin sign, also with no chat.
- A product no chat takes offers "Copy the command to stop it" (or to go on) instead.
- "Stop them too" is in the toast after Stop answering while helpers run, as a sentence to the chat: there is no write
  that stops helpers.
