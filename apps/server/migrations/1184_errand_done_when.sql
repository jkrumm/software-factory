-- An Errand says when it is done: a command whose exit 0 means done (`--done-when`), beside `check_command`.
ALTER TABLE factory.errands ADD COLUMN done_when text;
