# The page of one agent (`/agents/<id>`)

**Who and question.** The owner, when he wants to know of one building agent: is it on the right thing, or is it stuck?
**Answer at rest.** The present step in words ("Landing: waits for CI", since when). Afterwards the agent's closing sentence.
**Figures.** Time per step, account, machine, cost. Drawing: scene 6 of the prototype and shots `06-agent-*`.

**Surface.** Title and a link to the Issue; then, at work: the bar of five phases (solid done, blue current, hatched
waiting, outline to come), the present step, its sentences newest first with one grey line for what lay between, the
terminal one click deeper. Ended: closing sentence, what it left, the time bar by kind, the story in order. Beside it
(under it on a narrow column): plan, account, machine, time, cost, helpers, a chat's agents before it.

**Sources.** `GET /v1/sessions/:id/story` (read each second while at work, not while the tab is hidden), the Issue, its
spans for the waits, `GET /v1/sessions/:id/screen` on a click. A chat's agent: the chat's read for title and renewals.

**Not here.** Writing to it, Stop, its changes so far (tk-agent-write). The tab in a chat (tk-side-notes).
