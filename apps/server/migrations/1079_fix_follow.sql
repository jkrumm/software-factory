-- What a fix repaired (`read fix-follow`): the fix and revert commits blamed, the commits their old code lines came
-- from, and the commits each ship's landed range added, so a blamed commit is traced to the Issue that shipped it.

-- A fix or revert commit that was blamed, with the old code lines it changed (0: it only added lines).
CREATE TABLE factory.fix_scans (
  repo text NOT NULL,
  sha text NOT NULL,
  committed_at timestamptz NOT NULL,
  code_lines integer NOT NULL,
  scanned_at timestamptz NOT NULL,
  PRIMARY KEY (repo, sha)
);

-- One link per fix and blamed commit: the lines of the fix that came from it and their share of the fix.
CREATE TABLE factory.fix_links (
  repo text NOT NULL,
  fix_sha text NOT NULL,
  blamed_sha text NOT NULL,
  lines integer NOT NULL,
  share double precision NOT NULL,
  PRIMARY KEY (repo, fix_sha, blamed_sha),
  FOREIGN KEY (repo, fix_sha) REFERENCES factory.fix_scans (repo, sha)
);
CREATE INDEX fix_links_by_blamed ON factory.fix_links (repo, blamed_sha);

-- The commits of a ship's landed range (`quality_evidence` of kind commits); `landed_at` is the committer time of the range's head.
CREATE TABLE factory.landed_commits (
  evidence_id text NOT NULL REFERENCES factory.quality_evidence (id),
  repo text NOT NULL,
  sha text NOT NULL,
  landed_at timestamptz NOT NULL,
  PRIMARY KEY (evidence_id, sha)
);
CREATE INDEX landed_commits_by_sha ON factory.landed_commits (repo, sha);
