-- Issue 14257 (plan row in-kinds): a kept answer is dropped only for a change that moves it, so two facts nothing announced
-- until now say so: a Decision that reached the owner, and a plan ranked, paused, resumed, shelved or closed. Expand only
-- (rollback: DROP TRIGGER for each of the two). The triggers only observe.
CREATE TRIGGER changes_decision_reached AFTER INSERT ON factory.decision_steps
  FOR EACH ROW WHEN (NEW.step = 'owner') EXECUTE FUNCTION factory.changes_table('decision', 'reached');
CREATE TRIGGER changes_plan_events AFTER INSERT ON factory.plan_events
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('plan', 'status');
