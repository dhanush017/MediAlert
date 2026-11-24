import type { FastifyInstance } from "fastify";
import { writeAudit } from "../audit.js";
import type { AppDeps } from "../types.js";
import { withTransaction } from "../db.js";
import { CONSENT_TYPE, CONSENT_VERSION } from "../telegram/consent.js";
import { ensureDoseEventsForAll } from "./events.js";
import { processMissedDoseAlerts } from "./missed.js";
import { verifyQStashRequest } from "./qstash.js";

interface ReminderRow {
  id: string;
  patient_id: string;
  telegram_chat_id: string;
  medicine_name: string;
  dosage: string | null;
}

const REMINDER_BATCH_SIZE = 250;

async function sendDueReminders(deps: AppDeps, now: Date): Promise<number> {
  const candidates = await deps.pool.query<{ id: string }>(
    `SELECT d.id
       FROM dose_events d
       JOIN schedules s ON s.id = d.schedule_id
       JOIN medicines m ON m.id = s.medicine_id
       JOIN users u ON u.id = m.patient_id
      WHERE d.status = 'scheduled' AND d.scheduled_time <= $1
        AND m.deleted_at IS NULL AND u.deleted_at IS NULL
        AND u.telegram_chat_id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM consents c
           WHERE c.user_id = u.id AND c.consent_type = $2 AND c.version = $3
        )
      ORDER BY d.scheduled_time, d.id
      LIMIT $4`,
    [now, CONSENT_TYPE, CONSENT_VERSION, REMINDER_BATCH_SIZE],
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
            WHERE d.id = $1 AND d.status = 'scheduled' AND d.scheduled_time <= $2
              AND m.deleted_at IS NULL AND u.deleted_at IS NULL
              AND u.telegram_chat_id IS NOT NULL
              AND EXISTS (
                SELECT 1 FROM consents c
                 WHERE c.user_id = u.id AND c.consent_type = $3 AND c.version = $4
              )
            FOR UPDATE OF d`,
          [candidate.id, now, CONSENT_TYPE, CONSENT_VERSION],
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
  app.post("/api/process-reminders", async (request, reply) => {
    const { qstashEndpointUrl, qstashCurrentSigningKey, qstashNextSigningKey } = deps.config;
    if (!qstashEndpointUrl || !qstashCurrentSigningKey || !qstashNextSigningKey) {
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

    const now = deps.clock.now();
    const generated = await ensureDoseEventsForAll(deps.pool, now);
    const missed = await processMissedDoseAlerts(deps, now);
    const remindersSent = await sendDueReminders(deps, now);
    return reply.send({
      ok: true,
      doseEventsCreated: generated,
      remindersSent,
      ...missed,
    });
  });
}
