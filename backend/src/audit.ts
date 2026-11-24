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
      entry.previousState === undefined ? null : JSON.stringify(entry.previousState),
      entry.newState === undefined ? null : JSON.stringify(entry.newState),
      entry.source,
    ],
  );
}
