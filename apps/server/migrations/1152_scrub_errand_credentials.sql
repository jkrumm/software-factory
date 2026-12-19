-- A command's output was stored as printed, so a Backblaze `account authorize` left the master key's auth token on an
-- Errand. The server now scrubs that output before it stores it; this scrubs what is there, the copies an Issue's
-- events carry included.
UPDATE factory.errands SET
  done_note = regexp_replace(done_note, c.pattern, c.keep, 'g'),
  check_note = regexp_replace(check_note, c.pattern, c.keep, 'g'),
  screen_note = regexp_replace(screen_note, c.pattern, c.keep, 'g'),
  run_head = regexp_replace(run_head, c.pattern, c.keep, 'g'),
  run_tail = regexp_replace(run_tail, c.pattern, c.keep, 'g')
FROM (VALUES (
  '((?:accountAuthToken|authorizationToken|applicationKey)["'']?\s*[:=]\s*["'']?)[^\s"'',}&]{4,}|\yK00\d[A-Za-z0-9+/]{27}',
  '\1[redacted]'
)) AS c(pattern, keep)
WHERE concat_ws(' ', done_note, check_note, screen_note, run_head, run_tail) ~ c.pattern;

UPDATE factory.issue_events e
SET payload = jsonb_set(e.payload, ARRAY[f.field], to_jsonb(regexp_replace(e.payload ->> f.field, c.pattern, c.keep, 'g')))
FROM (VALUES ('noted', 'text'), ('errand_done', 'ran'), ('errand_done', 'turnedAway'), ('errand_done', 'resolved'),
  ('errand_turned_back', 'note'))
  AS f(kind, field),
(VALUES (
  '((?:accountAuthToken|authorizationToken|applicationKey)["'']?\s*[:=]\s*["'']?)[^\s"'',}&]{4,}|\yK00\d[A-Za-z0-9+/]{27}',
  '\1[redacted]'
)) AS c(pattern, keep)
WHERE e.kind = f.kind AND e.payload ->> f.field ~ c.pattern;
