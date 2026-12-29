-- Issue 12626 (plan row cl-stream): the change stream says queue, plan, place and agent too, so the Console no longer polls
-- for them. Expand only (rollback: DROP TRIGGER for each changes_* trigger named here). The triggers only observe.

-- A change of the host's or an account's readings comes many times a minute: one row per interval says "read again".
CREATE INDEX changes_place ON factory.changes (subject, at) WHERE kind = 'place';

CREATE FUNCTION factory.changes_place() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM factory.changes
    WHERE kind = 'place' AND subject = TG_ARGV[0] AND at > clock_timestamp() - make_interval(secs => TG_ARGV[1]::int)
  ) THEN
    PERFORM factory.note_change('place', NULL, TG_ARGV[0], '{}');
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER changes_host_samples AFTER INSERT ON factory.host_samples
  FOR EACH STATEMENT EXECUTE FUNCTION factory.changes_place('load', '60');
CREATE TRIGGER changes_capacity_readings AFTER INSERT ON factory.capacity_readings
  FOR EACH STATEMENT EXECUTE FUNCTION factory.changes_place('account', '300');

-- One change per row written, never per statement: a pass's UPDATE that matches nothing, or writes what stands, says
-- nothing. `TG_ARGV` is the kind and the word.
CREATE FUNCTION factory.changes_table() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM factory.note_change(TG_ARGV[0], NULL, TG_ARGV[1], '{}');
  RETURN NULL;
END $$;

-- An agent's step (a slot taken or given back) and a turn at the merge window move a change between stations.
CREATE TRIGGER changes_slot_holds AFTER INSERT ON factory.slot_holds
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('agent', 'step');
CREATE TRIGGER changes_slot_holds_released AFTER UPDATE ON factory.slot_holds
  FOR EACH ROW WHEN (OLD.released_at IS NULL AND NEW.released_at IS NOT NULL)
  EXECUTE FUNCTION factory.changes_table('agent', 'step');
CREATE TRIGGER changes_merge_windows AFTER INSERT ON factory.merge_windows
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('agent', 'merge');
CREATE TRIGGER changes_merge_windows_moved AFTER UPDATE ON factory.merge_windows
  FOR EACH ROW WHEN (OLD.released_at IS DISTINCT FROM NEW.released_at OR OLD.acquired_at IS DISTINCT FROM NEW.acquired_at)
  EXECUTE FUNCTION factory.changes_table('agent', 'merge');
CREATE TRIGGER changes_team_events AFTER INSERT ON factory.team_events
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('agent', 'team');

CREATE TRIGGER changes_queue_next AFTER INSERT OR DELETE ON factory.queue_next
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('queue', 'next');
CREATE TRIGGER changes_queue_next_moved AFTER UPDATE ON factory.queue_next
  FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION factory.changes_table('queue', 'next');
CREATE TRIGGER changes_queue_lending AFTER INSERT OR DELETE ON factory.queue_lending
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('queue', 'lending');
CREATE TRIGGER changes_queue_lending_moved AFTER UPDATE ON factory.queue_lending
  FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION factory.changes_table('queue', 'lending');
CREATE TRIGGER changes_planning_prios AFTER INSERT ON factory.planning_prios
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('queue', 'prio');
CREATE TRIGGER changes_planning_prios_moved AFTER UPDATE ON factory.planning_prios
  FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION factory.changes_table('queue', 'prio');
CREATE TRIGGER changes_planning_gates AFTER INSERT ON factory.planning_gates
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('queue', 'gate');
CREATE TRIGGER changes_planning_gates_moved AFTER UPDATE ON factory.planning_gates
  FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION factory.changes_table('queue', 'gate');

CREATE TRIGGER changes_plans AFTER INSERT ON factory.plans
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('plan', 'plan');
CREATE TRIGGER changes_plans_moved AFTER UPDATE ON factory.plans
  FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION factory.changes_table('plan', 'plan');
CREATE TRIGGER changes_plan_rows AFTER INSERT OR DELETE ON factory.plan_rows
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('plan', 'row');
CREATE TRIGGER changes_plan_rows_moved AFTER UPDATE ON factory.plan_rows
  FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION factory.changes_table('plan', 'row');
CREATE TRIGGER changes_product_live AFTER INSERT ON factory.product_live
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('plan', 'live');
CREATE TRIGGER changes_product_live_moved AFTER UPDATE ON factory.product_live
  FOR EACH ROW WHEN (
    OLD.commit IS DISTINCT FROM NEW.commit OR OLD.since IS DISTINCT FROM NEW.since OR OLD.problem IS DISTINCT FROM NEW.problem
    OR OLD.behind IS DISTINCT FROM NEW.behind OR OLD.bumps IS DISTINCT FROM NEW.bumps
    OR OLD.waiting_since IS DISTINCT FROM NEW.waiting_since)
  EXECUTE FUNCTION factory.changes_table('plan', 'live');

-- What the owner or the queue changes about what may run: a product paused or drained, places set, a quiet window, away.
CREATE TRIGGER changes_queue_states AFTER INSERT OR DELETE ON factory.capacity_queue_states
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('queue', 'state');
CREATE TRIGGER changes_queue_states_moved AFTER UPDATE ON factory.capacity_queue_states
  FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION factory.changes_table('queue', 'state');
CREATE TRIGGER changes_queue_places AFTER INSERT OR DELETE ON factory.queue_places
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('queue', 'places');
CREATE TRIGGER changes_queue_places_moved AFTER UPDATE ON factory.queue_places
  FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION factory.changes_table('queue', 'places');
CREATE TRIGGER changes_quiet_window AFTER INSERT OR DELETE ON factory.quiet_window
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('queue', 'quiet');
CREATE TRIGGER changes_quiet_window_moved AFTER UPDATE ON factory.quiet_window
  FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION factory.changes_table('queue', 'quiet');
CREATE TRIGGER changes_away AFTER INSERT ON factory.away
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('queue', 'away');
CREATE TRIGGER changes_away_moved AFTER UPDATE ON factory.away
  FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION factory.changes_table('queue', 'away');
CREATE TRIGGER changes_limit_cures AFTER INSERT ON factory.limit_cures
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('queue', 'cure');
-- a new limit; the figures of the one that stands move with the readings
CREATE TRIGGER changes_limit_now AFTER INSERT ON factory.limit_now
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('queue', 'limit');
CREATE TRIGGER changes_initiatives AFTER INSERT OR DELETE ON factory.initiatives
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('plan', 'initiative');
CREATE TRIGGER changes_matters_later AFTER INSERT ON factory.matters_later
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('signal', 'later');
CREATE TRIGGER changes_matters_later_moved AFTER UPDATE ON factory.matters_later
  FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION factory.changes_table('signal', 'later');
CREATE TRIGGER changes_insights AFTER INSERT ON factory.insights
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('signal', 'insight');
CREATE TRIGGER changes_insights_ended AFTER UPDATE OF ended_at ON factory.insights
  FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION factory.changes_table('signal', 'insight');
CREATE TRIGGER changes_artifact_seen AFTER INSERT ON factory.artifact_seen
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('artifact', 'seen');
CREATE TRIGGER changes_artifact_seen_moved AFTER UPDATE ON factory.artifact_seen
  FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION factory.changes_table('artifact', 'seen');
CREATE TRIGGER changes_thread_rhythms AFTER INSERT OR DELETE ON factory.thread_rhythms
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('thread', 'rhythm');
CREATE TRIGGER changes_thread_rhythms_moved AFTER UPDATE ON factory.thread_rhythms
  FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION factory.changes_table('thread', 'rhythm');
CREATE TRIGGER changes_thread_plans AFTER INSERT OR DELETE ON factory.thread_plans
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('thread', 'plans');

-- The parts of a chat no trigger said yet.
-- A new chat comes with its first message, which says so itself.
CREATE TRIGGER changes_threads AFTER UPDATE OF title, products, ended_at, pinned_at, joined_into, reopened_at, tier, effort ON factory.threads
  FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION factory.changes_table('thread', 'chat');
CREATE TRIGGER changes_thread_notes AFTER INSERT ON factory.thread_notes
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('thread', 'notes');
CREATE TRIGGER changes_marks AFTER INSERT ON factory.marks
  FOR EACH ROW EXECUTE FUNCTION factory.changes_table('thread', 'mark');
CREATE TRIGGER changes_marks_moved AFTER UPDATE ON factory.marks
  FOR EACH ROW WHEN (OLD IS DISTINCT FROM NEW) EXECUTE FUNCTION factory.changes_table('thread', 'mark');
