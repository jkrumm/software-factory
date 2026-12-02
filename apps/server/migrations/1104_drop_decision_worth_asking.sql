-- The owner's worth-asking flag on a Decision left: no reader or writer remains (it was set on 0 of 33 answers in 25 days).
-- The column's CHECK goes with it. The decision_steps values 'judge' and 'back' stay as the history of Decisions settled that way.
ALTER TABLE factory.decisions DROP COLUMN worth_asking;
