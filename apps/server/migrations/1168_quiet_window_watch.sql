-- What the planning pass saw of the quiet window: its early opening, its project's last activity and its early end.
ALTER TABLE factory.quiet_window
  ADD COLUMN opened_at timestamptz,
  ADD COLUMN quiet_since timestamptz,
  ADD COLUMN ran_at timestamptz,
  ADD COLUMN idle_since timestamptz,
  ADD COLUMN ended_at timestamptz;
