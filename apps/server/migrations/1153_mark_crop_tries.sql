-- Issue 8596 (plan row marks-agent-crop): how often each crop of a mark was tried. A crop's column holds its file's path, or
-- "crop failed: <reason>" after a failed try; the pass claims a try before it runs the browser. Expand only.
ALTER TABLE factory.marks
  ADD COLUMN crop_before_tries integer NOT NULL DEFAULT 0,
  ADD COLUMN crop_after_tries integer NOT NULL DEFAULT 0;
