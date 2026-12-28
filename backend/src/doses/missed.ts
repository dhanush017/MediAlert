import { writeAudit } from "../audit.js";
import { withTransaction, type Db } from "../db.js";
import type { AppDeps } from "../types.js";
import { CONSENT_TYPE, CONSENT_VERSION } from "../telegram/consent.js";

export const MISSED_AFTER_MS = 60 * 60 * 1000;
const MISSED_STREAK_THRESHOLD = 3;
const MISSED_BATCH_SIZE = 500;

interface IdRow {
  id: string;
}

interface DoseStatus {
  status: string;
  was_reminded: boolean;
}

interface AlertRow {
  id: string;
  patient_id: string;
  medicine_id: string;
}

async function markOverdueDoses(deps: AppDeps, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - MISSED_AFTER_MS);
  const candidates = await deps.pool.query<IdRow>(
    "SELECT id FROM dose_events " +
      "WHERE status IN ('scheduled', 'reminded') AND scheduled_time <= $1 " +
      "ORDER BY scheduled_time, id LIMIT $2",
    [cutoff, MISSED_BATCH_SIZE],
  );

  let marked = 0;
  for (const candidate of candidates.rows) {
    const changed = await withTransaction(deps.pool, async (client) => {
      const found = await client.query<{ id: string; status: string }>(
        "SELECT id, status FROM dose_events " +
          "WHERE id = $1 AND status IN ('scheduled', 'reminded') AND scheduled_time <= $2 FOR UPDATE",
        [candidate.id, cutoff],
      );
      const dose = found.rows[0];
      if (!dose) return false;

      await client.query(
        "UPDATE dose_events SET status = 'missed', resolved_at = $2 WHERE id = $1",
        [dose.id, now],
      );
      await writeAudit(client, {
        actorUserId: null,
        action: "dose_marked_missed",
        targetTable: "dose_events",
        targetId: dose.id,
        previousState: { status: dose.status },
        newState: { status: "missed" },
        source: "system",
      });
      return true;
    });
    if (changed) marked += 1;
  }
  return marked;
}

async function latestDoseStatuses(db: Db, medicineId: string, now: Date): Promise<DoseStatus[]> {
  const result = await db.query<DoseStatus>(
    "SELECT d.status, d.reminded_at IS NOT NULL AS was_reminded FROM dose_events d " +
      "JOIN schedules s ON s.id = d.schedule_id " +
      "JOIN medicines m ON m.id = s.medicine_id " +
      "JOIN users p ON p.id = m.patient_id " +
      "WHERE m.id = $1 AND d.scheduled_time <= $2 AND m.deleted_at IS NULL AND p.deleted_at IS NULL " +
      "AND s.frequency = 'daily' " +
      "AND d.status <> 'cancelled' " +
      "AND EXISTS (SELECT 1 FROM consents c WHERE c.user_id = p.id AND c.consent_type = $3 AND c.version = $4) " +
      "ORDER BY d.scheduled_time DESC, d.id DESC LIMIT $5",
    [medicineId, now, CONSENT_TYPE, CONSENT_VERSION, MISSED_STREAK_THRESHOLD],
  );
  return result.rows;
}

function hasMissedStreak(statuses: DoseStatus[]): boolean {
  return (
    statuses.length === MISSED_STREAK_THRESHOLD &&
    statuses.every((dose) => dose.status === "missed" && dose.was_reminded)
  );
}

async function openMissedStreakAlerts(deps: AppDeps, now: Date): Promise<number> {
  const candidates = await deps.pool.query<IdRow>(
    "WITH ranked AS (" +
      "SELECT s.medicine_id, d.status, d.reminded_at, row_number() OVER (PARTITION BY s.medicine_id ORDER BY d.scheduled_time DESC, d.id DESC) AS dose_rank " +
      "FROM dose_events d JOIN schedules s ON s.id = d.schedule_id " +
      "JOIN medicines m ON m.id = s.medicine_id JOIN users p ON p.id = m.patient_id " +
      "WHERE d.scheduled_time <= $1 AND s.frequency = 'daily' AND m.deleted_at IS NULL AND p.deleted_at IS NULL " +
      "AND d.status <> 'cancelled' " +
      "AND EXISTS (SELECT 1 FROM consents c WHERE c.user_id = p.id AND c.consent_type = $2 AND c.version = $3)" +
      ") SELECT medicine_id AS id FROM ranked WHERE dose_rank <= $4 " +
      "GROUP BY medicine_id HAVING count(*) = $4 " +
      "AND bool_and(status = 'missed' AND reminded_at IS NOT NULL)",
    [now, CONSENT_TYPE, CONSENT_VERSION, MISSED_STREAK_THRESHOLD],
  );

  let opened = 0;
  for (const candidate of candidates.rows) {
    const created = await withTransaction(deps.pool, async (client) => {
      if (!hasMissedStreak(await latestDoseStatuses(client, candidate.id, now))) return false;
      const medicine = await client.query<{ patient_id: string }>(
        "SELECT m.patient_id FROM medicines m JOIN users p ON p.id = m.patient_id " +
          "WHERE m.id = $1 AND m.deleted_at IS NULL AND p.deleted_at IS NULL " +
          "AND EXISTS (SELECT 1 FROM consents c WHERE c.user_id = p.id AND c.consent_type = $2 AND c.version = $3)",
        [candidate.id, CONSENT_TYPE, CONSENT_VERSION],
      );
      const patientId = medicine.rows[0]?.patient_id;
      if (!patientId) return false;

      const inserted = await client.query<{ id: string }>(
        "INSERT INTO alerts (patient_id, medicine_id, kind) VALUES ($1, $2, 'missed_streak') " +
          "ON CONFLICT (patient_id, medicine_id, kind) WHERE closed_at IS NULL DO NOTHING RETURNING id",
        [patientId, candidate.id],
      );
      const alertId = inserted.rows[0]?.id;
      if (!alertId) return false;
      await writeAudit(client, {
        actorUserId: null,
        action: "missed_streak_alert_opened",
        targetTable: "alerts",
        targetId: alertId,
        newState: { kind: "missed_streak" },
        source: "system",
      });
      return true;
    });
    if (created) opened += 1;
  }
  return opened;
}

async function closeResolvedAlerts(deps: AppDeps, now: Date): Promise<number> {
  const alerts = await deps.pool.query<AlertRow>(
    "SELECT id, patient_id, medicine_id FROM alerts WHERE closed_at IS NULL",
  );
  let closed = 0;
  for (const alert of alerts.rows) {
    const changed = await withTransaction(deps.pool, async (client) => {
      const current = await client.query<AlertRow>(
        "SELECT id, patient_id, medicine_id FROM alerts WHERE id = $1 AND closed_at IS NULL FOR UPDATE",
        [alert.id],
      );
      const row = current.rows[0];
      if (!row || hasMissedStreak(await latestDoseStatuses(client, row.medicine_id, now)))
        return false;

      await client.query("UPDATE alerts SET closed_at = $2 WHERE id = $1", [row.id, now]);
      await writeAudit(client, {
        actorUserId: null,
        action: "missed_streak_alert_closed",
        targetTable: "alerts",
        targetId: row.id,
        previousState: { kind: "missed_streak", closed: false },
        newState: { kind: "missed_streak", closed: true },
        source: "system",
      });
      return true;
    });
    if (changed) closed += 1;
  }
  return closed;
}

async function sendPendingAlerts(deps: AppDeps, now: Date): Promise<number> {
  const pending = await deps.pool.query<IdRow>(
    "SELECT id FROM alerts WHERE closed_at IS NULL AND notified_at IS NULL ORDER BY opened_at, id",
  );
  let notified = 0;
  let failed = 0;

  for (const item of pending.rows) {
    try {
      const sent = await withTransaction(deps.pool, async (client) => {
        const found = await client.query<{
          id: string;
          patient_id: string;
          medicine_id: string;
          medicine_name: string;
        }>(
          "SELECT a.id, a.patient_id, a.medicine_id, m.name AS medicine_name FROM alerts a " +
            "JOIN medicines m ON m.id = a.medicine_id JOIN users p ON p.id = a.patient_id " +
            "WHERE a.id = $1 AND a.closed_at IS NULL AND a.notified_at IS NULL " +
            "AND m.deleted_at IS NULL AND p.deleted_at IS NULL " +
            "AND EXISTS (SELECT 1 FROM consents c WHERE c.user_id = p.id AND c.consent_type = $2 AND c.version = $3) " +
            "FOR UPDATE OF a",
          [item.id, CONSENT_TYPE, CONSENT_VERSION],
        );
        const alert = found.rows[0];
        if (!alert || !hasMissedStreak(await latestDoseStatuses(client, alert.medicine_id, now))) {
          return false;
        }

        const caregivers = await client.query<{ telegram_chat_id: string }>(
          "SELECT DISTINCT u.telegram_chat_id FROM caregiver_links cl " +
            "JOIN users u ON u.id = cl.caregiver_id " +
            "WHERE cl.patient_id = $1 AND cl.status = 'active' AND u.deleted_at IS NULL " +
            "AND u.telegram_chat_id IS NOT NULL " +
            "AND EXISTS (SELECT 1 FROM consents c WHERE c.user_id = u.id AND c.consent_type = $2 AND c.version = $3)",
          [alert.patient_id, CONSENT_TYPE, CONSENT_VERSION],
        );
        if (caregivers.rows.length === 0) return false;

        const text =
          "MediAlert: three consecutive doses of " +
          alert.medicine_name +
          " have been recorded as missed. Please check in with the patient.";
        for (const caregiver of caregivers.rows) {
          await deps.telegram.sendMessage(Number(caregiver.telegram_chat_id), text);
        }
        await client.query("UPDATE alerts SET notified_at = $2 WHERE id = $1", [alert.id, now]);
        await writeAudit(client, {
          actorUserId: null,
          action: "missed_streak_alert_notified",
          targetTable: "alerts",
          targetId: alert.id,
          newState: { caregiverCount: caregivers.rows.length },
          source: "system",
        });
        return true;
      });
      if (sent) notified += 1;
    } catch {
      failed += 1;
    }
  }
  if (failed > 0) throw new Error("One or more caregiver alerts could not be delivered");
  return notified;
}

export async function processMissedDoseAlerts(
  deps: AppDeps,
  now: Date,
): Promise<{
  dosesMarkedMissed: number;
  alertsOpened: number;
  alertsClosed: number;
  alertsNotified: number;
  overdueDosesRemaining: number;
}> {
  const dosesMarkedMissed = await markOverdueDoses(deps, now);
  const alertsClosed = await closeResolvedAlerts(deps, now);
  const alertsOpened = await openMissedStreakAlerts(deps, now);
  const alertsNotified = await sendPendingAlerts(deps, now);
  const overdue = await deps.pool.query<{ count: string }>(
    "SELECT count(*)::text AS count FROM dose_events " +
      "WHERE status IN ('scheduled', 'reminded') AND scheduled_time <= $1",
    [new Date(now.getTime() - MISSED_AFTER_MS)],
  );
  return {
    dosesMarkedMissed,
    alertsOpened,
    alertsClosed,
    alertsNotified,
    overdueDosesRemaining: Number(overdue.rows[0]?.count ?? 0),
  };
}
