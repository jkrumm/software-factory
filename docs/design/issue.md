# Issue page

**Who and question.** The owner, from a link or the peek: does this Issue wait on me, and where does it stand?

**Answer at rest.** The strip when something waits on him (what to do, one button), the milestones with the next one
marked. Dates and size are one line.

**Surface.** The shared head: the title, then one line of facts (state chips, dates, size, its agent). Under it the tool row with the tabs, then the summary and what waits on him. Tabs: Its way ([issue-way.md](issue-way.md)), Overview,
History, Evidence, Asks (`?tab=` way, overview, activity, evidence, checkpoints). A closed change lists Its way first and
opens on it; an open one lists it second and opens on the overview. Beside them the properties and the chain.

**Form.** `Alert` for the strip, `RowList` for "Where it stands" (`lib/issue-page.ts`: `waitingOnYou`, `milestones`).
The agents' figures are one closed fold at the foot of Overview ("How the agent worked"); its line says attempts, active
time, turns and cost without opening it. History shows the milestones and hides the agents' steps behind a button.
Evidence starts with what the last accepted ship shows (picture, tried line, address) and folds the commits, the CI rail
and the attempt number of each ship.

**Not shown.** The seat on chain rows; the attempts' state sentences, which only repeat the state.
