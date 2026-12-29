# The page of one agent (`/agents/<id>`)

**Who and question.** The owner, when he wants to know of one building agent: is it on the right thing, or is it stuck?
**Answer at rest.** The present step in words ("Landing: waits for CI", since when). Afterwards the agent's closing sentence.
**Figures.** Time per step, account, machine, cost. Drawing: scene 6 of the prototype and shots `06-agent-*`.

**Surface.** Title and a link to the Issue; then, at work: the bar of five phases (solid done, blue current, hatched
waiting, outline to come), the present step, its sentences newest first with one grey line for what lay between, the
terminal one click deeper. Ended: closing sentence, what it left, the time bar by kind, the story in order. Beside it
(under it on a narrow column): plan, account, machine, time, cost, helpers, a chat's agents before it.

**Sources.** `GET /v1/sessions/:id/story` (while at work it is pushed on `.../story/stream`, and read each second only while that carries nothing and the tab is not hidden), the Issue, its
spans for the waits, `GET /v1/sessions/:id/screen` on a click. A chat's agent: the chat's read for title and renewals.

**Acting on it.** Beside the title: "Changes" and "Stop" ("Go on" while his word holds the Issue). Under the story: the
box "Write to this agent", with his latest message and what became of it ("goes in when its turn ends", "typed 14:36").
A chat's agent has the chat's box. No question before Stop: it holds the Issue and keeps branch and session. "Changes so
far" opens beside the story, which then gives it half, or in a sheet over it where the window is narrower than a desk: files with lines added and removed, one opens its diff. It is read
on the click and by "Again", never by a timer (`GET /v1/sessions/:id/changes`).

**Shot round, 2026-12-27** (seeded world, 1800, 1280, 800 touch and 390; dark and light). The reviewer's P1, changes
pushing the running step off a narrow screen, is fixed by the sheet. Left as basalt-ui draws them: the box's height and
the diff's own file header.

**Not here.** Cancelling an Issue, the keyboard of its terminal, comments on lines (the pull request has them). The tab in
a chat (tk-side-notes).
