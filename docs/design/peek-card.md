# Peek: one change, the same from everywhere

- Who opens it: the owner, from Work, a product, a chat, Flow or Find, while he keeps that page in view.
- The question it answers: what is this change, where does it stand, and is anything his?
- The figures that answer it: its station on the way from building to proving, the time there against the usual, and what there is now or why it was ordered. No figure cards, no tabs.

## The panel

560 px over the right edge of the page, nothing reflows; on a phone it fills the content area between the app's header and
bar. The entry is `components/peek/change-entry.tsx` (the model in `lib/change-entry.ts`); the change's page
([issue.md](issue.md)) draws the same parts at full width. Drawn in `clear.md`, "Change panel".

1. **Path.** Where it was opened from and its state ("Work / Building"), previous and next through the list it came from,
   Open full page, Close.
2. **Name**, then what there is now (the ship's sentence) or why.
3. **State.** Station words over a six-step bar; "Checking for 41 min, usually 7 min" in the warn tone when stuck; what it
   waits for when queued; who it was made for when shipped.
4. **What is his** (a question, a yes, a check), then its agent's last sentence with its time, the Agents block
   ([issue.md](issue.md); its links open the change's page at that attempt), then the picture of a ship.
5. **Facts.** Product, Plan, Here, Cost (the agent stands in its block).
6. **Its chat**, **Decided for you** with "Do it differently", **Waits on** and **Blocks**.
7. **Folded:** Checked or Done when, How it was built, The whole order, History.
8. **Foot.** The first act that works is the button; the rest behind "...".

## Open beside a chat

Act "beside" (key B): the chat that ordered the change, else a talk, with the panel docked next to it and the
chat readable and writable. Grey with "No chat to stand beside" where neither exists.

## Not here

The box to write to its agent: the panel has the act, the box belongs to the page of a running change.
