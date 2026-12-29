# Queued

The room behind the Overview's "Queued" figure (`/work/queued`, `components/overview/queue.tsx`). The names and the look of all
rooms are in `apps/console/DESIGN.md` "The Overview and its rooms".

**Who and question.** The owner, after seeing how much is queued: what can start, in which order, and why the rest cannot.

**Answering figures.** How many are queued, and how long the filed work lasts with the product that runs dry first.

**Surface.** The room's frame, then the number with its one line, then two parts that share the two filters (Product,
Reason): **Can start** in the order the factory takes them, numbered, a change put first marked "next"; **Cannot yet**
grouped by the reason that holds each, the largest group first, each group with what ends it; above them every reason
with its count, so the first screen answers them all, and a click narrows to one. Two parts, not four states:
he asks what can start.

**Form.** Lists, one row per change: title, product and plan, what ends its wait, further reasons. "Build it next" behind a
row (`components/overview/build-next.tsx`, also in the panel of a change); Undo where the change is first. 100 rows, then
"all N". Filters and "all" are in the address.

**States.** The page shows admission's newest look and starts none: a look older than ten minutes greys the part; before
the first look after a start of the server it says there is nothing to show yet and draws no list. An empty line says
"The line is empty." A work repo's changes read "Other work" for callers who may not see them.

**Phone.** Two lines a row; "Build it next" is in the panel the row opens.
