-- Day 4: track caregiver alert delivery and grant the app role the required alert access.
ALTER TABLE alerts ADD COLUMN notified_at timestamptz;
GRANT SELECT, INSERT, UPDATE ON alerts TO medialert_app;
