-- Plan row dk-rule-show: how often a "do it yourself" word was used. Its use is a raise or request answered with it, which
-- stores nothing but the refusal's count, so that row names the word. Expand only.
ALTER TABLE factory.errand_refusals ADD COLUMN permission_id text;

-- The later Errands of one matter turned back with the same words leave no word of their own: the word names them, so
-- taking it back ends their hold too.
ALTER TABLE factory.permissions ADD COLUMN folded_sources text[] NOT NULL DEFAULT '{}';
