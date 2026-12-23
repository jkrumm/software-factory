-- A slot row of the step of the landing that holds its project's merge window (NL85).
ALTER TABLE factory.capacity_slots ADD COLUMN window_step boolean NOT NULL DEFAULT false;
