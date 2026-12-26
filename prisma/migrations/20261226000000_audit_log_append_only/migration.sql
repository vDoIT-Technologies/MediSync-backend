-- BE-009: Add actor_phone for patient-initiated audit events and enforce append-only audit_logs.

ALTER TABLE "audit_logs" ADD COLUMN IF NOT EXISTS "actor_phone" TEXT;

-- Prevent UPDATE and DELETE on audit_logs at the database level so the table is strictly append-only.
CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only; % is not allowed', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_logs_append_only ON "audit_logs";

CREATE TRIGGER audit_logs_append_only
BEFORE UPDATE OR DELETE ON "audit_logs"
FOR EACH ROW
EXECUTE FUNCTION prevent_audit_log_mutation();
