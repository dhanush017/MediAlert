import type { FastifyInstance } from "fastify";
import { writeAudit } from "../audit.js";
import { withTransaction } from "../db.js";
import type { AppDeps } from "../types.js";
import { CONSENT_TYPE, CONSENT_VERSION } from "../telegram/consent.js";
import { ensureDoseEventsForAll } from "./events.js";
import { MISSED_AFTER_MS, processMissedDoseAlerts } from "./missed.js";
import { verifyQStashRequest } from "./qstash.js";

interface ReminderRow {
  id: string;
  patient_id: string;
  telegram_chat_id: string;
  medicine_name: string;
  dosage: string | null;
}

const REMINDER_BATCH_SIZE = 250;
const SCHEDULER_LOCK_ID = 1_097_101_002;
const SCHEDULER_STALE_AFTER_MS = 15 * 60 * 1000;

function isSchedulerConfigured(deps: AppDeps): boolean {
  const { qstashEndpointUrl, qstashCurrentSigningKey, qstashNextSigningKey } = deps.config;
  return Boolean(qstashEndpointUrl && qstashCurrentSigningKey && qstashNextSigningKey);
}

async function sendDueReminders(deps: AppDeps, now: Date): Promise<number> {
  const reminderCutoff = new Date(now.getTime() - MISSED_AFTER_MS);
  const candidates = await deps.pool.query<{ id: string }>(
    `SELECT d.id
       FROM dose_events d
       JOIN schedules s ON s.id = d.schedule_id
       JOIN medicines m ON m.id = s.medicine_id
       JOIN users u ON u.id = m.patient_id
      WHERE d.status = 'scheduled' AND d.scheduled_time > $2 AND d.scheduled_time <= $1
        AND s.frequency = 'daily'
        AND m.deleted_at IS NULL AND u.deleted_at IS NULL
        AND u.telegram_chat_id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM consents c
           WHERE c.user_id = u.id AND c.consent_type = $3 AND c.version = $4
        )
      ORDER BY d.scheduled_time, d.id
      LIMIT $5`,
    [now, reminderCutoff, CONSENT_TYPE, CONSENT_VERSION, REMINDER_BATCH_SIZE],
  );

  let sent = 0;
  let failed = 0;
  for (const candidate of candidates.rows) {
    try {
      const delivered = await withTransaction(deps.pool, async (client) => {
        const result = await client.query<ReminderRow>(
          `SELECT d.id, u.id AS patient_id, u.telegram_chat_id, m.name AS medicine_name, m.dosage
             FROM dose_events d
             JOIN schedules s ON s.id = d.schedule_id
             JOIN medicines m ON m.id = s.medicine_id
             JOIN users u ON u.id = m.patient_id
            WHERE d.id = $1 AND d.status = 'scheduled'
              AND d.scheduled_time > $3 AND d.scheduled_time <= $2
              AND s.frequency = 'daily'
              AND m.deleted_at IS NULL AND u.deleted_at IS NULL
              AND u.telegram_chat_id IS NOT NULL
              AND EXISTS (
                SELECT 1 FROM consents c
                 WHERE c.user_id = u.id AND c.consent_type = $4 AND c.version = $5
              )
            FOR UPDATE OF d, s, m`,
          [candidate.id, now, reminderCutoff, CONSENT_TYPE, CONSENT_VERSION],
        );
        const reminder = result.rows[0];
        if (!reminder) return false;

        const dosage = reminder.dosage ? ` (${reminder.dosage})` : "";
        await deps.telegram.sendMessage(
          Number(reminder.telegram_chat_id),
          `It's time to take ${reminder.medicine_name}${dosage}.`,
          [
            { text: "Taken", callback_data: `dose:${reminder.id}:taken` },
            { text: "Skipped", callback_data: `dose:${reminder.id}:skipped` },
          ],
        );

        await client.query(
          `UPDATE dose_events SET status = 'reminded', reminded_at = $2 WHERE id = $1`,
          [reminder.id, now],
        );
        await writeAudit(client, {
          actorUserId: null,
          action: "dose_reminded",
          targetTable: "dose_events",
          targetId: reminder.id,
          previousState: { status: "scheduled" },
          newState: { status: "reminded" },
          source: "system",
        });
        return true;
      });
      if (delivered) sent += 1;
    } catch {
      // Continue through this batch; return an error below so QStash retries failed deliveries.
      failed += 1;
    }
  }

  if (failed > 0) throw new Error(`Failed to deliver ${failed} reminder(s)`);
  return sent;
}

export async function registerReminderRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.get("/health/scheduler", async (_request, reply) => {
    if (!isSchedulerConfigured(deps)) {
      return reply.code(503).send({ status: "not_configured" });
    }

    const result = await deps.pool.query<{
      last_started_at: Date | null;
      last_succeeded_at: Date | null;
      last_failed_at: Date | null;
      last_failure_code: string | null;
      last_outcome: string;
    }>(
      `SELECT last_started_at, last_succeeded_at, last_failed_at, last_failure_code, last_outcome
         FROM scheduler_health WHERE singleton = true`,
    );
    const row = result.rows[0];
    if (!row) return reply.code(503).send({ status: "unavailable" });

    const now = deps.clock.now();
    const lastActivity =
      row.last_outcome === "failed"
        ? row.last_failed_at
        : row.last_outcome === "running"
          ? row.last_started_at
          : row.last_succeeded_at;
    const recent =
      lastActivity !== null && now.getTime() - lastActivity.getTime() <= SCHEDULER_STALE_AFTER_MS;
    const status = !recent
      ? "stale"
      : row.last_outcome === "failed"
        ? "degraded"
        : row.last_outcome === "running"
          ? "running"
          : "ok";
    return reply.code(status === "ok" || status === "running" ? 200 : 503).send({
      status,
      lastOutcome: row.last_outcome,
      lastStartedAt: row.last_started_at?.toISOString() ?? null,
      lastSucceededAt: row.last_succeeded_at?.toISOString() ?? null,
      lastFailedAt: row.last_failed_at?.toISOString() ?? null,
      lastFailureCode: row.last_failure_code,
    });
  });

  app.post("/api/process-reminders", async (request, reply) => {
    const { qstashEndpointUrl, qstashCurrentSigningKey, qstashNextSigningKey } = deps.config;
    if (!isSchedulerConfigured(deps)) {
      return reply.code(503).send({ error: "scheduler_not_configured" });
    }
    if (request.url !== "/api/process-reminders") {
      return reply.code(401).send({ error: "unauthorized" });
    }

    const signature = request.headers["upstash-signature"];
    const valid = await verifyQStashRequest({
      signature: typeof signature === "string" ? signature : undefined,
      body: request.rawBody ?? Buffer.alloc(0),
      endpointUrl: qstashEndpointUrl,
      currentSigningKey: qstashCurrentSigningKey,
      nextSigningKey: qstashNextSigningKey,
    });
    if (!valid) return reply.code(401).send({ error: "unauthorized" });

    const schedulerClient = await deps.pool.connect();
    let locked = false;
    try {
      const acquired = await schedulerClient.query<{ locked: boolean }>(
        "SELECT pg_try_advisory_lock($1) AS locked",
        [SCHEDULER_LOCK_ID],
      );
      locked = acquired.rows[0]?.locked ?? false;
      if (!locked) return reply.code(503).send({ error: "scheduler_already_running" });

      const now = deps.clock.now();
      let failureCode = "scheduler_heartbeat";
      try {
        await schedulerClient.query(
          "UPDATE scheduler_health SET last_started_at = $1, last_outcome = 'running' " +
            "WHERE singleton = true",
          [now],
        );
        failureCode = "dose_event_generation";
        const generation = await withTransaction(deps.pool, (client) =>
          ensureDoseEventsForAll(client, now),
        );
        failureCode = "missed_dose_processing";
        const missed = await processMissedDoseAlerts(deps, now);
        failureCode = "reminder_delivery";
        const remindersSent = await sendDueReminders(deps, now);
        await schedulerClient.query(
          "UPDATE scheduler_health SET last_succeeded_at = $1, last_outcome = 'succeeded' " +
            "WHERE singleton = true",
          [now],
        );
        return reply.send({
          ok: true,
          doseEventsCreated: generation.created,
          patientsSkippedInvalidTimezone: generation.patientsSkippedInvalidTimezone,
          remindersSent,
          ...missed,
        });
      } catch {
        await schedulerClient.query(
          `UPDATE scheduler_health
              SET last_failed_at = $1, last_failure_code = $2, last_outcome = 'failed'
            WHERE singleton = true`,
          [deps.clock.now(), failureCode],
        );
        return reply.code(503).send({ error: "scheduler_run_failed", failureCode });
      }
    } finally {
      try {
        if (locked) {
          await schedulerClient.query("SELECT pg_advisory_unlock($1)", [SCHEDULER_LOCK_ID]);
        }
      } finally {
        schedulerClient.release();
      }
    }
  });
}
