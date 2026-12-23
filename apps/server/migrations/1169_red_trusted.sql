-- A red on a step host whose last judged reds there were all red on the mini too is the answer, with no second run
-- (`red_trusted`); counted so every tenth is still confirmed.
ALTER TABLE factory.step_costs ADD COLUMN red_trusted boolean;
