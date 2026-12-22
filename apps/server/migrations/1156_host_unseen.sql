-- What the class rows cannot name (app/loops/host.ts): the core seconds all cores were busy since the last class
-- snapshot, from the kernel's tick counters, and the processes started per second, from the pid counter. The busy seconds
-- no class holds are stored as the class `unseen` in host_class_samples, so the hourly rollups carry them too.
ALTER TABLE factory.host_samples ADD COLUMN cpu_busy_seconds double precision;
ALTER TABLE factory.host_samples ADD COLUMN process_starts_per_s double precision;
