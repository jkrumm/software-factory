-- A command's output was stored on its Errand as printed, so a Backblaze `account authorize` left the master key's
-- auth token on one. The server now scrubs a done's note and output before they are stored; this scrubs what is there.
UPDATE factory.errands SET
  done_note = regexp_replace(done_note, c.pattern, c.keep, 'g'),
  check_note = regexp_replace(check_note, c.pattern, c.keep, 'g'),
  run_head = regexp_replace(run_head, c.pattern, c.keep, 'g'),
  run_tail = regexp_replace(run_tail, c.pattern, c.keep, 'g')
FROM (VALUES (
  '((?:accountAuthToken|authorizationToken|applicationKey)["'']?\s*[:=]\s*["'']?)[^\s"'',}&]{4,}',
  '\1[redacted]'
)) AS c(pattern, keep)
WHERE concat_ws(' ', done_note, check_note, run_head, run_tail) ~ c.pattern;
