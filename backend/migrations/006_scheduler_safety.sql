ALTER TABLE dose_events DROP CONSTRAINT dose_events_status_check;
ALTER TABLE dose_events ADD CONSTRAINT dose_events_status_check
  CHECK (status IN ('scheduled', 'reminded', 'taken', 'skipped', 'missed', 'cancelled'));
ALTER TABLE schedules ADD CONSTRAINT schedules_daily_only
  CHECK (frequency = 'daily') NOT VALID;
UPDATE dose_events
   SET status = 'cancelled'
 WHERE status IN ('scheduled', 'reminded')
   AND schedule_id IN (SELECT id FROM schedules WHERE frequency <> 'daily');

CREATE TABLE scheduler_health (
  singleton             boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  last_started_at       timestamptz,
  last_succeeded_at     timestamptz,
  last_failed_at        timestamptz,
  last_failure_code     text,
  last_outcome          text NOT NULL DEFAULT 'never'
                        CHECK (last_outcome IN ('never', 'running', 'succeeded', 'failed'))
);

INSERT INTO scheduler_health (singleton) VALUES (true);
GRANT SELECT, UPDATE ON scheduler_health TO medialert_app;

CREATE FUNCTION audit_state_field_is_safe(field_name text, field_value jsonb)
RETURNS boolean AS $$
DECLARE
  value_text text;
BEGIN
  IF jsonb_typeof(field_value) NOT IN ('string', 'number', 'boolean') THEN
    RETURN false;
  END IF;
  value_text := field_value #>> '{}';
  CASE field_name
    WHEN 'id' THEN
      RETURN value_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
    WHEN 'medicine_id' THEN
      RETURN value_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
    WHEN 'frequency' THEN
      RETURN value_text = 'daily';
    WHEN 'status' THEN
      RETURN value_text = ANY(ARRAY[
        'pending', 'active', 'revoked', 'scheduled', 'reminded', 'taken',
        'skipped', 'missed', 'cancelled'
      ]);
    WHEN 'kind' THEN
      RETURN value_text = 'missed_streak';
    WHEN 'closed' THEN
      RETURN jsonb_typeof(field_value) = 'boolean';
    WHEN 'caregiverCount' THEN
      RETURN jsonb_typeof(field_value) = 'number'
        AND value_text ~ '^(0|[1-9][0-9]*)$'
        AND value_text::numeric <= 1000000;
    WHEN 'role' THEN
      RETURN value_text = ANY(ARRAY['patient', 'caregiver', 'both']);
    WHEN 'consent_type' THEN
      RETURN value_text = 'bot_terms';
    WHEN 'version' THEN
      RETURN value_text ~ '^bot_terms-[A-Za-z0-9._-]{1,60}$';
    WHEN 'deleted' THEN
      RETURN field_value = 'true'::jsonb;
    ELSE
      RETURN false;
  END CASE;
END;
$$ LANGUAGE plpgsql IMMUTABLE;

CREATE FUNCTION audit_state_has_safe_fields(state jsonb) RETURNS boolean AS $$
BEGIN
  IF state IS NULL THEN
    RETURN true;
  END IF;
  IF jsonb_typeof(state) <> 'object' THEN
    RETURN false;
  END IF;
  RETURN NOT EXISTS (
    SELECT 1
      FROM jsonb_each(state) AS fields(key, value)
     WHERE NOT audit_state_field_is_safe(fields.key, fields.value)
  );
END;
$$ LANGUAGE plpgsql IMMUTABLE;

CREATE FUNCTION reject_unsafe_audit_state() RETURNS trigger AS $$
BEGIN
  IF NOT audit_state_has_safe_fields(NEW.previous_state)
     OR NOT audit_state_has_safe_fields(NEW.new_state) THEN
    RAISE EXCEPTION 'audit_logs contains a disallowed state field';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_logs_safe_state
  BEFORE INSERT ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION reject_unsafe_audit_state();
