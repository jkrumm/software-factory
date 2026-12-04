-- A hold off a step host ends when the step image it judged changes (issue 4854): a red now records the image revision it
-- ran on (`disagreement.imageRevision`). software-factory declares no Dockerfile of its own, so its reds before the Node
-- pin (revision 5, 2026-12-04T14:22Z) ran on revision 4 at most; its check-fast was held until 2026-12-07 on them. Other
-- projects' reds stay without one: some ran on the repo's own image, and their benches end within hours.
UPDATE factory.step_costs
SET disagreement = disagreement || '{"imageRevision": 4}'::jsonb
WHERE disagreed AND name LIKE 'software-factory %' AND at < '2026-12-04T14:22:00Z'
  AND disagreement IS NOT NULL AND NOT disagreement ? 'imageRevision' AND NOT disagreement ? 'wrote';
