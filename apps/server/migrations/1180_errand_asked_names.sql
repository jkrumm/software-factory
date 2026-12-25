-- A request no Issue raised says which product and plan it is about, as its asker named them: project and plan names.
ALTER TABLE factory.errands ADD COLUMN ask_repo text, ADD COLUMN ask_plan text;
