-- The queue loop left: its row in factory.loop_passes is dead history (the read of that table skips a name the code does
-- not know), deleted for tidiness. Its calls (loop_calls), the edges it added
-- (planning_edges) and the ones it took back (queue_edge_removals) stay as history; no table is dropped.
DELETE FROM factory.loop_passes WHERE loop = 'queue';
