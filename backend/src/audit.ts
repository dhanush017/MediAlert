import type { Db } from "./db.js";

export type AuditSource = "web" | "telegram" | "system";

export interface AuditEntry {
  actorUserId: string | null;
  action: string;
  targetTable: string;
  targetId: string | null;
  previousState?: unknown;
  newState?: unknown;
  source: AuditSource;
}

const safeStateFields = new Set([
  "id",
  "medicine_id",
  "frequency",
  "status",
  "kind",
  "closed",
  "caregiverCount",
  "role",
  "consent_type",
  "version",
  "deleted",
]);

const stateFieldValidators: Record<string, (value: unknown) => boolean> = {
  id: (value) =>
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value),
  medicine_id: (value) =>
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value),
  frequency: (value) => value === "daily",
  status: (value) =>
    typeof value === "string" &&
    [
      "pending",
      "active",
      "revoked",
      "scheduled",
      "reminded",
      "taken",
      "skipped",
      "missed",
      "cancelled",
    ].includes(value),
  kind: (value) => value === "missed_streak",
  closed: (value) => typeof value === "boolean",
  caregiverCount: (value) => Number.isSafeInteger(value) && Number(value) >= 0,
  role: (value) => value === "patient" || value === "caregiver" || value === "both",
  consent_type: (value) => value === "bot_terms",
  version: (value) => typeof value === "string" && /^bot_terms-[A-Za-z0-9._-]{1,60}$/.test(value),
  deleted: (value) => value === true,
};

export function serializeSafeState(value: unknown): string | null {
  if (value === undefined) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Audit state must be a non-sensitive object");
  }
  const entries = Object.entries(value);
  for (const [key, fieldValue] of entries) {
    const validate = safeStateFields.has(key) ? stateFieldValidators[key] : undefined;
    if (!validate || !validate(fieldValue)) {
      throw new Error(`Unsafe audit state field: ${key}`);
    }
  }
  return JSON.stringify(Object.fromEntries(entries));
}

/** Appends one row to audit_logs. Call it inside the same transaction as the change it records. */
export async function writeAudit(db: Db, entry: AuditEntry): Promise<void> {
  await db.query(
    `INSERT INTO audit_logs
       (actor_user_id, action, target_table, target_id, previous_state, new_state, source)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      entry.actorUserId,
      entry.action,
      entry.targetTable,
      entry.targetId,
      serializeSafeState(entry.previousState),
      serializeSafeState(entry.newState),
      entry.source,
    ],
  );
}
