-- A pushed MacBook command that met a screen it could not use waits for the owner's screen: what the MacBook said then
-- ('locked', or 'idle' for a command that needs it in use). The next push of the Errand, or the screen coming back, clears it.

ALTER TABLE factory.errands ADD COLUMN screen_wait text CHECK (screen_wait IN ('locked', 'idle'));
