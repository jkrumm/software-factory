# A room beside a chat

**Who and when.** The owner, talking to an agent about the machine while he looks at it.

**The one question.** What does the room say, without leaving the talk?

**What answers it.** The room itself (`lib/rooms.ts`), unchanged in content, at the right of the talk from 1200 px and as a
tab below it. The room's head is the tab: its name, "+" for another room, "Open alone" and close.

- **Address.** `/chats/<id>/<room>` plus the room's own fields (`at`, `window`, filters), so a link, Back and a reload keep it.
  `behind=yes`: one of the chat's own tabs stands over the room.
- **Width.** A room lays out by the pane it has (`lib/pane.ts`), never by the window.
- **Links.** A link to another room stays in the right half; any other leaves the chat, and Back returns.
- **One at a time.** No chat over a room, no two rooms.
