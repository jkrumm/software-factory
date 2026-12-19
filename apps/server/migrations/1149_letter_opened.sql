-- The daily letter's tap (row writing-form-letter): `opened_at` is when the owner first opened the Console from the letter's
-- link, null until he does. The first open stands. Expand only: nothing reads it but `opened(day, at)` and the letter read.
ALTER TABLE factory.letters ADD COLUMN opened_at timestamptz;
