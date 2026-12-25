-- An Errand the owner answered instead of doing or turning back. It closes as `not_needed`, so the release before still
-- reads the row, and `answered` tells it apart: `done_note` holds his words, and the same need is not raised again for
-- 48 hours.
ALTER TABLE factory.errands ADD COLUMN answered boolean;
