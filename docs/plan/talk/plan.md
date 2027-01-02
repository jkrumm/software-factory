---
product: software-factory
title: He talks to his products in chats, one for each undertaking, and their agents plan, build, answer and end
name: Talk
about: [software-factory, dotfiles, basalt-ui]
outcome: The owner asks, plans, starts work and judges results in chats of the Console and types nothing into a terminal tab on ten of fourteen days.
decided:
  - date: 2026-12-25
    words: "B1 yes but without FaceID of course"
  - date: 2026-12-25
    words: "B2 yes of course I guess"
  - date: 2026-12-25
    words: "Sounds great still not quite sure if we maybe dont need multiple agents some times or kind of keep them per plan per project or so not really sure also we need to really tangle the ClaudEcode session really good and be able to handover to new session or compact or loop etc. and have a great visualization of it"
  - date: 2026-12-25
    words: "ours usually wants waaayy more autonomy and less friciton and way more agentic enablement and autonomy maximum"
  - date: 2026-12-25
    words: "amazing UX for the new factory including plan chats and artifacts etc. inside it nicely wired [...] highly polished and very very readable [...] so I can ditch Herdr"
  - date: 2026-12-26
    words: "I just hope that it actually turns out feasible to build in this way, and it will be like this, basically"
  - date: 2026-12-26
    words: "really wondering about the chat implementation, how we really work with cloud code chats and bundle them and render them and interact with them and so on [...] I really, really hope that you can really greatly, deeply plan that."
  - date: 2026-12-26
    words: "maybe we should leave the voice transcription to native apps. And then just push it into there."
  - date: 2026-12-26
    words: "just be nice to have like a general agent [...] like a mother agent where I can just talk to [...] not in a specific project, not for the target to plan anything or so, just to kind of talk to it, relaxed"
chunks:
  The ground: [console, record, chat, hook, runner, lib]
  The agent: [thread]
  Talking: [look, talk, answer, for, iris, rail, all, files, ask, new]
  Beside the talk: [side, send, result]
  Planning in it: [plan]
  Agents at work: [agent]
  The proof: [read]
---

What is not quoted above is this plan's.

**A chat belongs to one undertaking.** It hangs under a product, may touch several, and holds none, one or many plans. It is no open
agent: agents come and go behind it, and he never does their housekeeping. It has one page of notes, ends by itself with three lines
and opens again when he writes. Open chats see each other and can write to each other; there is no coordinator.
One chat is the exception: "Just talk" (tk-talk-just) has no product and no undertaking, never ends and is only for talking.

| Object | Belongs to | Begins | Ends |
|-|-|-|-|
| Chat | a home product, or several products | he writes in New chat, or one is split off | by itself, or by End |
| Notes | its chat, every version kept | with the chat | stay |
| Plan | the chat that holds it, one at a time | agreed in the chat; it runs at once | its last step closes |
| Agent | its chat, one at a time | a message, a plan that ended, a rhythm | an hour of quiet, a full account, a fault |

On a screen it is a chat, in the code a thread with a number: `/chats/12`, `FACTORY_THREAD`, the actor `thread:12`.

**The path of a message.** The page stores it under an id made on the device. The server types one line into the chat's session, a
pointer and never the text. The session runs `factory thread take` (the receipt) and answers with its closing text; the Stop hook
stores it, one block a message. A message may be read twice and is answered once.

**Order.** The rows without a look start at once. The rows that draw a page wait on one edge, tk-look-word: his word on the prototype,
which he gave on 26 December (gate_85). The plans overview and desk hang their pages on the same edge, so he is asked once.
tk-answer-parts repairs what the review of 26 December found in the landed code; tk-chat-trial comes before the page: the first run of the whole chain against a real terminal, so the page is built on what really arrives. First use is tk-talk-live: he talks to the Factory and Argo. Then plans that run
from the chat, the rail, every product (tk-all-on), and what stands beside the talk. The page of a building agent (tk-side-agents)
needs no chat and comes early.

**What still goes to him** is his own operating contract: product direction, data loss that cannot be undone, spend, other people,
security policy. No approval, no login, no cap. A guard is a notice; Stop and Undo stand where something started.

**What reaches the Console from one of his devices is his.** The server tells such a request from one of the mini by the address the
tailnet's door writes (apps/server/src/api/tailnet-peer.ts). It cannot tell who holds the device, and a program on the mini can forge
the address. That keeps the record true and is no wall.

**Beside other plans.** see-ground gives facts (sg-hook-trial, sg-doc-*, sg-spans). overview draws the Factory card in the rail, the page of
a product and what opens first, and has the one read of what shipped (ov-page-shipped). desk has Yours, the Library, the reader of
documents with his marks, and "from now on".

**No-gos**
- No headless `claude -p`, no Agent SDK, no second server.
- No plan of a work repo in a tracked or pushed tree (NL18, amended 2027-01-02: a chat may be for a work repo, file there and put plans, which stay on the factory's host).
- No page that needs a sentence of an agent to be complete: code writes what is missing from the record.
- No microphone of our own: the phone hands voice to Iris.
- No old screen goes here. The plans overview and desk take theirs away, two weeks after each successor.

## Not now

- "From now on" said in a chat: when dk-rule-show is live and he has said it in a chat twice. Until then the agent writes it under Decided in the notes.
- A chat that writes to another chat on its own: when two chats worked against each other once. Until then each sees the others in its packet.
- Which session gave an answer in his name (tf-who-shown, tf-who-stored): when the retro makes a rule of words he never said. An agent in a chat acts under its own name anyway.
- A loop set to 0 shows red outside: when one is found switched off by a setting.
- A reading three days after the first chat: when he writes in a tab to a product that has chats and nobody can say why. tk-read-herdr reads the same after 14 days.
- Goals that wake an agent on a figure: when a rhythm (tk-plan-ends) was set only to watch one.
