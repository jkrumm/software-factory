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

| Act | Waits for |
|-|-|
| Open beside a chat | a change's panel beside a chat |
| A product: pin in the rail, its plans | the rail and product rows of plan `clear` |
| Stop: "Stop them too" | the helpers' own stop |
