# The page of one agent (`/agents/<id>`)

A change's lead (`lead-<issue>-<attempt>`) has no page of its own: the address leads to its change, with `?agent=` naming the attempt ([issue.md](issue.md)). What it said, its files, its screen, its helpers and the box to write to it stand there. This page is left to a chat's agent (`thread-<n>`), which has no change.

**Who and question.** The owner, when he wants to know of a chat's agent: is it on the right thing, or is it stuck?
**Answer at rest.** The present step in words, since when. Afterwards the agent's closing sentence.

**Surface.** Title and a link to the chat; at work: the bar of five phases (solid done, blue current, hatched waiting, outline to come), the present step, its sentences newest first with one grey line for what lay between, the chat's box, the terminal one click deeper. Ended: closing sentence, what it left, the time bar by kind, the story in order. Beside it: machine, helpers, the agents before it.

**Sources.** `GET /v1/sessions/:id/story` (while at work it is pushed on `.../story/stream`, and read each second only while that carries nothing and the tab is not hidden), the chat's read for title and renewals, `GET /v1/sessions/:id/screen` on a click.

**Not here.** Comments on lines of a diff.
