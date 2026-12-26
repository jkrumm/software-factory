---
product: software-factory
name: Overview
about:
  - software-factory
  - basalt-ui
outcome: He opens one page and sees what came out, what holds the factory back and what it already does about it, and every number there opens what it counted.
title: "Overview: seeing and steering the factory"
decided:
  - date: 2026-12-25
    words: "also missing Pulse stuff to see how much queued how much working how much achieved and shipped etc. also not soo compact great overview maybe this has good pieces though"
  - date: 2026-12-25
    words: "I'm really missing the pages for Pulse, for understanding the system, for steering the subscriptions, to see the throughput optimizations, to see how and where we run CI and like all of this really needs to be really improved."
  - date: 2026-12-25
    words: "we need to really see how and where what happens and have a really good dashboard to see like insights and data and stuff like that."
  - date: 2026-12-25
    words: "ours usually wants waaayy more autonomy and less friciton and way more agentic enablement and autonomy maximum"
  - date: 2026-12-26
    words: "I just hope that it actually turns out feasible to build in this way, and it will be like this, basically"
  - date: 2026-12-26
    words: "The tab set at the top [...] I'm not quite sure about those dynamics, if they are fully clear."
  - date: 2026-12-26
    words: "Maybe it would also be nice for the factory to see the structure with the queue manager, the throughput manager, the steward, agents and so on, and how the issues are coming in there and flowing, that they are all live or so"
  - date: 2026-12-26
    words: "leave that open probably for the people of how they want to do analytics and what they want to use. And not give them a tool that they would require to use."
chunks:
  Overview: [now, page]
  The clock: [clock]
  At work: [work]
  What is next: [next]
  The limit: [limit]
  Delivery: [ship, way]
  Machines: [mach]
  Flow: [flow]
  Tablet: [fit]
  Subscriptions: [subs]
  Impact: [worth]
  Products: [product]
  Broken: [broken]
  Parts of basalt-ui: [bui]
  The old pages go: [end]
  Reading: [read]
---

The Overview in place of Pulse, and the rooms behind it. What is not quoted above is this plan's.

**When it starts.** The reads and the parts of basalt-ui start at once: none of them needs his word on the prototype. Every page hangs on
one edge, tk-look-word of plan talk: his word, given on 26 December (gate_85). Subscriptions comes first then: usage
counts in full from 4 January. To hold the plan instead: `factory plan shelve software-factory/overview`.

**The first two rows bring the Overview:** ov-now-read, ov-page-top. The counts and the clock are true on that day; ov-now-limit adds what
holds it back to the largest words, and ov-page-products every product on the same hours.

**What he can do, and after which row**

| After | He can |
|-|-|
| ov-subs-room, ov-subs-offers | read whether the subscriptions last, and be told of a free reset; the first page after his word |
| ov-page-top | open one page: queued, at work, shipped, the last 24 hours |
| ov-now-limit, ov-page-products | read what holds it back this minute; see every product on the same hours |
| ov-page-card, ov-page-morning | see the state from any page; after a night read what came out and which clock runs |
| ov-clock-band | see what held each hour back, and whether a change to the machine helped |
| ov-work-list, ov-page-shipped, ov-broken-show | see where agents jam, what shipped, what is broken and who is on it |
| ov-limit-queue, ov-limit-room | see what stands in line and why, build something next, ask why this limit |
| ov-ship-lanes, ov-way-room | see where the minutes of one ship, and of all, went |
| ov-product-page, ov-worth-room | judge one product, and whether the work was worth it |
| ov-mach-room, ov-way-place | see how loaded each machine is, what runs there and who waits |
| ov-flow-room | see the whole factory move, with the standing agents where they act |
| ov-fit-tablet | do all of it on the tablet |
| ov-clock-drag, ov-page-week, ov-page-beside | ask for a stretch of hours; read a week by undertaking; keep a room beside a chat |
| ov-end-pulse, ov-end-factory | find one place where there were three |

**Rules every row keeps**

- One read serves card, Overview and rooms. A word has one definition, in packages/contract/src/now.ts. Rows add up to their head, or the rest is a row.
- Each part knows the time of its reading. Old is grey with that time, missing is hatched. Never zero, never blank, never the last value as new. ov-page-top brings the test for it; a later room joins its list.
- Solid is work, hatched waits, outline is to come, an amber ring was for nothing, red is broken. Amber means an act of his helps. The colours of the limits exist only in the band.
- A number opens the list it counted, the list opens the thing. "Ask about it" stands beside that with tk-ask-chip.
- An act goes at once and has Undo. The factory does the reversible step by itself and says so. Every act leaves its mark on the clock.
- An act that needs a chat copies its command until tk-ask-owner puts `SayInChat` in its place; there is no dead button.
- A missing part is a row in basalt-ui first (ov-bui-*). The Console may take its release the same day: bunfig.toml exempts it from the cooldown.

**Two rules of his stay his.** Lending places past the number he wrote (ov-next-places) and stopping research before building in a short
week (ov-subs-order) are built and off. Each stands as one question on its page.

**The other plans.** The right column takes Look at, Yours and Settled without you from plan desk and the writing box from plan talk; an empty
slot is not drawn. An agent's own page is tk-side-agents. Rows that wait for another plan: ov-page-beside and ov-product-page.

**How we will know:** ov-read-month, 28 days after. In 36 of 40 hours the limit was named rightly, and he asks half as often where things stand.

## Not in this plan

- No analytics or telemetry tool that a product would have to use: its page may show the links its project names.
- No approval, no login, no cap. A guard is a notice.
- No sentence of a model on these pages: every word comes from the record by code.
- No page that needs a chat to be complete.
- No score, no health light, no money for CI, no list of 700 ships.

## Not now

- The 34 promises of a count in docs/decisions.md, gone through one by one: when Impact shows decisions and he misses one.
- Red and flaky checks as a page: when the lost minutes (ov-ship-lost) name the same check three weeks running.
- Reading a few finished sessions with a judge, and drawing the seat by lot (p09): the first changes a written rule and needs his word.
- What visitors do and how fast a product answers: once those reads exist.
