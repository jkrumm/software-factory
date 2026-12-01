-- Issue 4220 (plan row ren-contract-cli-removed-checks): the enum CHECK lists leave the database. Every write parses with the
-- contract's zod enum first, so the second copy protected nothing a test could not, and it made every new reason, judge or
-- kind a migration. What stays: the lists on factory.issues and factory.issue_events (the guarded row and its log, where a
-- wrong word must not enter by any path), and every CHECK that is no word list (ranges, id patterns, pairings such as
-- "a waiting Issue has a wait reason"). A rollback across this migration is safe: an older release writes only words the
-- dropped lists allowed. `apps/server/test/work/vocab.test.ts` reads pg_constraint and fails when another table has a list.
ALTER TABLE factory.annotations DROP CONSTRAINT annotations_author_check;
ALTER TABLE factory.annotations DROP CONSTRAINT annotations_disposition_check;
ALTER TABLE factory.artifacts DROP CONSTRAINT artifacts_author_check;
ALTER TABLE factory.artifacts DROP CONSTRAINT artifacts_format_check;
ALTER TABLE factory.artifacts DROP CONSTRAINT artifacts_kind_check;
ALTER TABLE factory.capacity_queue_states DROP CONSTRAINT capacity_queue_states_set_by_check;
ALTER TABLE factory.capacity_queue_states DROP CONSTRAINT capacity_queue_states_state_check;
ALTER TABLE factory.changes DROP CONSTRAINT changes_kind_check;
ALTER TABLE factory.checkpoint_pages DROP CONSTRAINT checkpoint_pages_kind_check;
ALTER TABLE factory.checkpoint_rechecks DROP CONSTRAINT checkpoint_rechecks_by_check;
ALTER TABLE factory.checkpoint_rechecks DROP CONSTRAINT checkpoint_rechecks_kind_check;
ALTER TABLE factory.checkpoint_rechecks DROP CONSTRAINT checkpoint_rechecks_outcome_check;
ALTER TABLE factory.decision_steps DROP CONSTRAINT decision_steps_outcome_check;
ALTER TABLE factory.decision_steps DROP CONSTRAINT decision_steps_step_check;
ALTER TABLE factory.decisions DROP CONSTRAINT decisions_asked_by_check;
ALTER TABLE factory.decisions DROP CONSTRAINT decisions_settled_by_check;
ALTER TABLE factory.errands DROP CONSTRAINT errands_closed_by_check;
ALTER TABLE factory.errands DROP CONSTRAINT errands_closed_kind_check;
ALTER TABLE factory.errands DROP CONSTRAINT errands_host_check;
ALTER TABLE factory.errands DROP CONSTRAINT errands_need_check;
ALTER TABLE factory.errands DROP CONSTRAINT errands_run_status_check;
ALTER TABLE factory.errands DROP CONSTRAINT errands_screen_by_check;
ALTER TABLE factory.errands DROP CONSTRAINT errands_screen_wait_check;
ALTER TABLE factory.fix_commits DROP CONSTRAINT fix_commits_by_check;
ALTER TABLE factory.fix_commits DROP CONSTRAINT fix_commits_class_check;
ALTER TABLE factory.host_class_samples DROP CONSTRAINT host_class_samples_class_check;
ALTER TABLE factory.host_process_samples DROP CONSTRAINT host_process_samples_class_check;
ALTER TABLE factory.host_process_samples DROP CONSTRAINT host_process_samples_why_check;
ALTER TABLE factory.intake_door_unrouted DROP CONSTRAINT intake_door_unrouted_status_check;
ALTER TABLE factory.intake_signals DROP CONSTRAINT intake_signals_dismissed_by_check;
ALTER TABLE factory.intake_signals DROP CONSTRAINT intake_signals_kind_check;
ALTER TABLE factory.intake_signals DROP CONSTRAINT intake_signals_origin_check;
ALTER TABLE factory.intake_signals DROP CONSTRAINT intake_signals_state_check;
ALTER TABLE factory.intake_signals DROP CONSTRAINT intake_signals_trust_check;
ALTER TABLE factory.issue_effect_runs DROP CONSTRAINT issue_effect_runs_error_kind_check;
ALTER TABLE factory.lead_attempts DROP CONSTRAINT lead_attempts_effort_check;
ALTER TABLE factory.lead_attempts DROP CONSTRAINT lead_attempts_tier_check;
ALTER TABLE factory.lead_deliveries DROP CONSTRAINT lead_deliveries_kind_check;
ALTER TABLE factory.loop_calls DROP CONSTRAINT loop_calls_loop_check;
ALTER TABLE factory.loop_calls DROP CONSTRAINT loop_calls_outcome_check;
ALTER TABLE factory.loop_findings DROP CONSTRAINT loop_findings_direction_check;
ALTER TABLE factory.loop_findings DROP CONSTRAINT loop_findings_loop_check;
ALTER TABLE factory.loop_findings DROP CONSTRAINT loop_findings_verdict_check;
ALTER TABLE factory.planning_projects DROP CONSTRAINT planning_projects_source_check;
ALTER TABLE factory.quality_checks DROP CONSTRAINT quality_checks_outcome_check;
ALTER TABLE factory.quality_evidence DROP CONSTRAINT quality_evidence_kind_check;
ALTER TABLE factory.quality_ships DROP CONSTRAINT quality_ships_result_check;
ALTER TABLE factory.quality_watches DROP CONSTRAINT quality_watches_answer_check;
ALTER TABLE factory.queue_edge_removals DROP CONSTRAINT queue_edge_removals_kind_check;
ALTER TABLE factory.reaped_processes DROP CONSTRAINT reaped_processes_reason_check;
ALTER TABLE factory.reaped_processes DROP CONSTRAINT reaped_processes_signal_check;
ALTER TABLE factory.replans DROP CONSTRAINT replans_trigger_check;
ALTER TABLE factory.slot_waits DROP CONSTRAINT slot_waits_outcome_check;
ALTER TABLE factory.spec_paths DROP CONSTRAINT spec_paths_by_check;
ALTER TABLE factory.spec_paths DROP CONSTRAINT spec_paths_outcome_check;
ALTER TABLE factory.spec_paths DROP CONSTRAINT spec_paths_source_check;
ALTER TABLE factory.test_results DROP CONSTRAINT test_results_test_case_result_status_check;
ALTER TABLE factory.verdicts DROP CONSTRAINT verdicts_by_check;
ALTER TABLE factory.verdicts DROP CONSTRAINT verdicts_verdict_check;
