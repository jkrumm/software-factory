-- Issue 8360 (plan row marks-core-store): a mark the owner makes on a running page, its own record apart from Report
-- annotations (factory.annotations stays as it is). Expand only. Facts are stored, state is derived: a mark is a draft
-- while sent_at is null, sent once it is, answered when a disposition is set and closed when closed_at is; no column holds
-- the state and no column keeps a word-list CHECK (1099_drop_enum_checks.sql): the contract parses every write.

-- One page the owner marks on: a repo's origin and pathname. Its marks are one session.
CREATE TABLE factory.mark_sessions (
  id text PRIMARY KEY,
  repo text NOT NULL,
  origin text NOT NULL,
  pathname text NOT NULL,
  -- the url the session was opened on, its query and hash kept
  url text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (repo, origin, pathname)
);

-- Every write to a mark takes the next value: a page's stream reads its marks above the last rev it saw.
CREATE SEQUENCE factory.marks_rev AS bigint START 1;

CREATE TABLE factory.marks (
  -- the id a lead types: mark_<n>
  n bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- the digest of session, client timestamp, element path and comment: a repeated add stores one mark
  key text NOT NULL UNIQUE,
  session_id text NOT NULL REFERENCES factory.mark_sessions (id),
  repo text NOT NULL,
  url text NOT NULL,
  pathname text NOT NULL,
  -- the owner's words, verbatim
  comment text NOT NULL,
  element text NOT NULL,
  element_path text NOT NULL,
  full_path text,
  react_components jsonb,
  -- the element's data-src-file and data-src-loc attributes
  source_file text,
  source_loc text,
  bounding_box jsonb,
  viewport_width integer,
  viewport_height integer,
  dpr double precision,
  -- the whole annotation as the toolbar sent it
  payload jsonb NOT NULL,
  -- the send that took it out of the drafts; routed as one to an Issue or a holder
  batch text,
  issue_id text REFERENCES factory.issues (id),
  holder text,
  -- applied, deferred or declined (DISPOSITIONS), with the lead's note
  disposition text,
  note text,
  -- the closed mark of the same element this one reopens
  reopens bigint REFERENCES factory.marks (n),
  crop_before text,
  crop_after text,
  -- how often an answer was turned back to sent
  refiled integer NOT NULL DEFAULT 0,
  -- when its element was no longer found on the page
  lost_at timestamptz,
  created_at timestamptz NOT NULL,
  sent_at timestamptz,
  answered_at timestamptz,
  closed_at timestamptz,
  edited_at timestamptz,
  rev bigint NOT NULL DEFAULT nextval('factory.marks_rev')
);

CREATE INDEX marks_by_session_rev ON factory.marks (session_id, rev);
CREATE INDEX marks_by_element ON factory.marks (repo, pathname, element_path);
CREATE INDEX marks_by_issue ON factory.marks (issue_id);
CREATE INDEX marks_by_batch ON factory.marks (batch);

-- A terminal that holds a repo's sent marks for a while (HOLD_HOURS): at most one live hold per repo.
CREATE TABLE factory.mark_holds (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  repo text NOT NULL,
  terminal text NOT NULL,
  since timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  released_at timestamptz
);

CREATE UNIQUE INDEX mark_holds_live ON factory.mark_holds (repo) WHERE released_at IS NULL;
