---
product: software-factory
title: The Console becomes the one place the owner works in, so he can close Herdr
name: The product screen
about: [software-factory]
outcome: On ten of fourteen days the owner plans, reads, judges and steers his products in the Console and types nothing into a terminal tab.
later:
  when: The owner has read this plan. Its rows also need plan talk (the conversation) and four rows of talk-ground.
decided:
  - date: 2026-12-25
    words: "amazing UX for the new factory including plan chats and artifacts etc. inside it nicely wired like you have been planning"
  - date: 2026-12-25
    words: "so I can ditch Herdr"
  - date: 2026-12-25
    words: "But ours usually wants waaayy more autonomy and less friciton and way more agentic enablement and autonomy maximum"
chunks:
  The screen: [screen]
  Reports: [report]
  Results: [result]
  At work: [work]
  Pictures: [files]
  Every product: [more]
  Home: [home]
  The old screens go: [old]
  The proof: [read]
---

He has not commented on this part. What is not quoted above is this plan's. `factory plan promote software-factory/talk-screen` starts it;
the block above names no plan in `after`, because that would start it by itself.

**The form.** On the left the conversation with the product (plan talk builds it), on the right one of four tabs: Plan, Result, Reports,
At work. A tab comes with the row that fills it; no row ships an empty one. On a phone the conversation is the first of five tabs.
The drawings are `s1-home` to `s5-work`, `s1-phone` and `s2-phone` (png and html) in `~/.local/state/lenses-factory-next-2026-12/final/screens/`.
They show form and words; the parts are basalt-ui's and the tokens the Console's.

**What is reused.** The artifact reader with its comments, the marks and their pictures, the cards of Needs you with their answers, the change
stream, `read plan-roadmap`, `read plan-graph`, `read needs`, `read sessions`. A right side of the screen is a view of the record: it works while no agent runs.

**Where the drawings promise more than there is**
- *Live text of a building agent.* The server can read the screen of a terminal and a little history (`terminal.read` of Herdr Core): text, about
  120 lines, in under 0.1 seconds. So the tab shows a fresh picture of that text about once a second while he looks. It is no stream, nothing of
  it is stored, and what scrolled away is not there. A true stream exists (`terminal.attach`), as raw terminal bytes on another protocol: not built.
- *The sentence beside each agent* ("Writes the test for ..."). Nothing in the record says it. The list says the state and since when.
- *The microphone.* No command here turns speech into text for a message (`agw audio` knows meetings only). The keyboards of the iPhone and the Mac dictate into
  any text field, so the box needs nothing. No microphone is drawn.
- *A state for each number on a picture.* Marks on a running page have one each. Points on a picture belong to one message and share its state.

**No-gos**
- No login, no confirm step, no approval card. A guard is a notice.
- No second store of anything the record holds, no text written by a model on the server, no transcript read for its words.
- No conversation for a work repo.
- An old screen goes only two weeks after its successor is live, and its addresses go on working.
- Every read goes through apps/console/src/lib/api.ts, and a path comes from the router, never from `location.pathname`: a later demo build of the Console with recorded data then stays small.
