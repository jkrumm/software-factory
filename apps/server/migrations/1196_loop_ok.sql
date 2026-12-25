-- When each loop's pass last ended ok, apart from when it last ended (which a failed pass moves too): `read yours` says
-- since when the desk loop has not worked. Null until the first ok pass.
ALTER TABLE factory.loop_passes ADD COLUMN last_ok_at timestamptz;
