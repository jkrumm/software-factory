---
product: software-factory
title: The owner talks to a product in the Console and its agent plans, files and answers
name: Talk
about: [software-factory, dotfiles]
outcome: The owner asks, plans, starts work and judges results of a product in the Console and opens no terminal tab for it, with first words in under 30 seconds.
decided:
  - date: 2026-12-25
    words: "B1 yes but without FaceID of course"
  - date: 2026-12-25
    words: "B2 yes of course I guess"
  - date: 2026-12-25
    words: "But ours usually wants waaayy more autonomy and less friciton and way more agentic enablement and autonomy maximum"
  - date: 2026-12-25
    words: "amazing UX for the new factory including plan chats and artifacts etc. inside it nicely wired like you have been planning"
chunks:
  The conversation: [console, record, hook, runner, talk]
  The agent: [thread]
  Planning in it: [plan]
  Marks: [send, marks]
  The proof: [read]
---

The owner, 2026-12-24: one conversation per product in place of a row of terminal tabs. B1 is the conversation, B2 the right of its
agent to act. Everything below that is not quoted above is this plan's.

**The agent is a full Claude Code session** in the product's checkout, as one of his tabs is today: skills, shell, subagents, web.
It reads code and record, writes Reports, plans with him, lands the plan he agreed, files work and steers it. It does not edit the
product's code: that is an Issue or a step of a plan, built by a lead.

**No login and no confirm step.** What reaches the Console listener from one of his devices over the tailnet is his. The server tells
such a request from one of the mini by the address the tailnet's door writes (apps/server/src/api/tailnet-peer.ts). It cannot tell
who holds the device, nor an agent that uses a browser on his laptop, and a program on the mini can forge the address. This keeps the record true and is no wall.

**What still goes to him** is his own operating contract: product direction, data loss that cannot be undone, spend, other people,
security policy. One question at a time, with a recommendation. The agent never answers in his name a question put to him, and each act of it
is recorded as its own, with the number of his message or as its own idea.

**The path of a message.** The page stores it under an id made on the device. The server types one line into the product's
session, a pointer and never the text. The session runs `factory thread take` (the receipt) and answers with its closing text;
the Stop hook stores it, one block a message. A message may be read twice and is answered once.

**A guard is a notice, never a wall.** An unusual pace is told in the conversation; nothing is capped by the day. A retry
of the same act changes nothing, through its key.

**How the outcome is measured:** row tk-read-days, beside the building. It stops nothing.

**No-gos**
- No headless `claude -p`, no Agent SDK, no second server, no reading of a transcript for its words.
- Nothing the owner sees today goes away: tabs, screens and phone questions stay. Removal is another plan.
- Nothing wakes a session on a timer or a deploy. His message does, and the end or the stop of a plan that was landed from the conversation.
- No conversation for a work repo, and no write of an agent to one.
- The project screen, uploads, voice and the nightly reader are other plans.
