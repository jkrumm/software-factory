-- The hygiene and friction passes were written with a bare `::jsonb` over JSON text, which stores a jsonb string scalar: `report->>'scope'`
-- read null on every row, so the newest pass of each repo came back whatever its scope and a daily pass made the weekly full one due.
-- Writers now cast `::text::jsonb`; this turns the rows already stored into the objects and arrays they were meant to be.
UPDATE factory.hygiene_passes SET
  report = CASE WHEN jsonb_typeof(report) = 'string' THEN (report #>> '{}')::jsonb ELSE report END,
  judgment = CASE WHEN jsonb_typeof(judgment) = 'string' THEN (judgment #>> '{}')::jsonb ELSE judgment END,
  filed = CASE WHEN jsonb_typeof(filed) = 'string' THEN (filed #>> '{}')::jsonb ELSE filed END,
  over_budget = CASE WHEN jsonb_typeof(over_budget) = 'string' THEN (over_budget #>> '{}')::jsonb ELSE over_budget END,
  failed = CASE WHEN jsonb_typeof(failed) = 'string' THEN (failed #>> '{}')::jsonb ELSE failed END,
  lifecycle = CASE WHEN jsonb_typeof(lifecycle) = 'string' THEN (lifecycle #>> '{}')::jsonb ELSE lifecycle END,
  fixes = CASE WHEN jsonb_typeof(fixes) = 'string' THEN (fixes #>> '{}')::jsonb ELSE fixes END
WHERE jsonb_typeof(report) = 'string' OR jsonb_typeof(judgment) = 'string' OR jsonb_typeof(filed) = 'string'
  OR jsonb_typeof(over_budget) = 'string' OR jsonb_typeof(failed) = 'string'
  OR jsonb_typeof(lifecycle) = 'string' OR jsonb_typeof(fixes) = 'string';

UPDATE factory.friction_passes SET
  filed = CASE WHEN jsonb_typeof(filed) = 'string' THEN (filed #>> '{}')::jsonb ELSE filed END,
  over_budget = CASE WHEN jsonb_typeof(over_budget) = 'string' THEN (over_budget #>> '{}')::jsonb ELSE over_budget END,
  failed = CASE WHEN jsonb_typeof(failed) = 'string' THEN (failed #>> '{}')::jsonb ELSE failed END
WHERE jsonb_typeof(filed) = 'string' OR jsonb_typeof(over_budget) = 'string' OR jsonb_typeof(failed) = 'string';
