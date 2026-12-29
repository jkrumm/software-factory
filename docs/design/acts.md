# The acts

Who: the owner, at a change, a chat or a product, wherever its name stands. Question: what can I do with it?
Answer at rest: the menu itself, named by the thing, what it does above the ways to it.

Target: `clear.md` "The acts". Built for change, chat and product; another kind joins `lib/acts.ts` with the page that builds it.

## Where the list stands

| Way in | Where |
|-|-|
| Right click, long press, Shift F10 | every link to `/issues/N`, `/chats/N`, `/products/slug` |
| "..." | change page, chat head, product head |
| Panel foot | a change in the peek: the first act that works is the button, the rest behind "..." |
| Find | first group while a thing is in view; at rest it stands alone, above the commands |
| Keys | on a link in focus: A ask, U build it next, S stop, N new chat (product) |

One handler on the document serves every link (`components/acts/host.tsx`), so a new list of rows has its menu without code.
Rows carry no "..." of their own.

## Each act

- A write the Console listener allows, with Undo in the toast where a way back exists; or a sentence to the thing's chat,
  marked with the chat sign, with Undo while it is unread.
- One that cannot be done now stays, grey, with its reason in at most eight words.
- At most seven lines, then More. Open, Copy link, then More: Open in new tab, Copy command.
- After an act every query is read again, so counts follow.

## Not built yet

| Drawn | Why not |
|-|-|
| Open beside a chat (key B) | the rooms that stand beside a chat are the places; a change, chat or product page is none of them, and a panel lies over the chat instead |
| A product: pin in the rail | the write is there (`/v1/products/:key/pin`), but the rail lists no pinned product yet (row `cl-frame-rail`), so he would see nothing change |
| A change: "Start the check again" | the drawing's one proposal, for a stuck change in Find: not an act but a sentence to its agent, and the menu reads no "stuck" |
| Key letters in Find | basalt-ui's palette would bind a printed key for the whole page: it needs a part that only prints it |

## Stand-ins

- "Its plans" opens the repo's plan table. A product of several repos has none, so the line is grey there.
- "Stop them too" is in the toast after Stop answering while helpers run, as a sentence to the chat: there is no write
  that stops helpers.
