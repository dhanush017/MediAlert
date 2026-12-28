import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../types.js";
import { authenticate } from "../auth/middleware.js";
import { writeAudit } from "../audit.js";
import { withTransaction } from "../db.js";
import { hasCurrentConsent } from "../telegram/handler.js";
import { buildWeeklyAdherence, ensureDoseEventsForPatient, localDateAt } from "./events.js";

interface DoseRow {
  id: string;
  medicine_id: string;
  medicine_name: string;
  dosage: string | null;
  scheduled_time: Date;
  status: string;
  resolved_at: Date | null;
}

const idParams = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", format: "uuid" } },
} as const;

const resolveBody = {
  type: "object",
  required: ["status"],
  additionalProperties: false,
  properties: { status: { type: "string", enum: ["taken", "skipped"] } },
} as const;

function toDose(row: DoseRow) {
  return {
    id: row.id,
    medicineId: row.medicine_id,
    medicineName: row.medicine_name,
    dosage: row.dosage,
    scheduledAt: row.scheduled_time.toISOString(),
    status: row.status,
    resolvedAt: row.resolved_at?.toISOString() ?? null,
  };
}

export async function registerDoseRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const auth = { preHandler: authenticate(deps) };

  app.get("/doses/today", auth, async (request, reply) => {
    const result = await withTransaction(deps.pool, async (client) => {
      const patientId = request.userId!;
      const userResult = await client.query(
        `SELECT 1 FROM users WHERE id = $1 AND deleted_at IS NULL`,
        [patientId],
      );
      if ((userResult.rowCount ?? 0) === 0) return { error: "not_found" as const };
      if (!(await hasCurrentConsent(client, request.userId!))) {
        return { error: "consent_required" as const };
      }

      const generated = await ensureDoseEventsForPatient(client, patientId, deps.clock.now());
      if ("error" in generated) return generated;

      const doses = await client.query<DoseRow>(
        `SELECT d.id, m.id AS medicine_id, m.name AS medicine_name, m.dosage,
                d.scheduled_time, d.status, d.resolved_at
           FROM dose_events d
           JOIN schedules s ON s.id = d.schedule_id
           JOIN medicines m ON m.id = s.medicine_id
          WHERE m.patient_id = $1 AND m.deleted_at IS NULL AND s.frequency = 'daily'
            AND d.status <> 'cancelled'
            AND (d.scheduled_time AT TIME ZONE $2::text)::date = $3::date
          ORDER BY d.scheduled_time, m.name`,
        [patientId, generated.timeZone, generated.date],
      );

      return { date: generated.date, doses: doses.rows.map(toDose) };
    });

    if ("error" in result) {
      const statusCode =
        result.error === "consent_required" ? 403 : result.error === "invalid_timezone" ? 422 : 404;
      return reply.code(statusCode).send({ error: result.error });
    }
    return reply.send(result);
  });

  app.post<{ Params: { id: string }; Body: { status: "taken" | "skipped" } }>(
    "/doses/:id/resolve",
    { ...auth, schema: { params: idParams, body: resolveBody } },
    async (request, reply) => {
      const outcome = await withTransaction(deps.pool, async (client) => {
        if (!(await hasCurrentConsent(client, request.userId!))) {
          return { error: "consent_required" as const };
        }

        const found = await client.query<{ status: string }>(
          `SELECT d.status
             FROM dose_events d
             JOIN schedules s ON s.id = d.schedule_id
             JOIN medicines m ON m.id = s.medicine_id
            WHERE d.id = $1 AND m.patient_id = $2 AND m.deleted_at IS NULL
              AND s.frequency = 'daily'
              AND d.status <> 'cancelled'
            FOR UPDATE OF d`,
          [request.params.id, request.userId],
        );
        const current = found.rows[0]?.status;
        if (!current) return { error: "not_found" as const };
        if (current === request.body.status) {
          return { status: current };
        }
        if (!["scheduled", "reminded", "missed"].includes(current)) {
          return { error: "already_resolved" as const, status: current };
        }

        await client.query(`UPDATE dose_events SET status = $2, resolved_at = $3 WHERE id = $1`, [
          request.params.id,
          request.body.status,
          deps.clock.now(),
        ]);
        await writeAudit(client, {
          actorUserId: request.userId!,
          action: "dose_resolved",
          targetTable: "dose_events",
          targetId: request.params.id,
          previousState: { status: current },
          newState: { status: request.body.status },
          source: "web",
        });
        return { status: request.body.status };
      });

      if ("error" in outcome) {
        const statusCode =
          outcome.error === "consent_required" ? 403 : outcome.error === "not_found" ? 404 : 409;
        return reply.code(statusCode).send(outcome);
      }
      return reply.send({ id: request.params.id, status: outcome.status });
    },
  );

  app.get("/doses/analytics", auth, async (request, reply) => {
    const patientId = request.userId!;
    const userResult = await deps.pool.query<{ timezone: string }>(
      `SELECT timezone FROM users WHERE id = $1 AND deleted_at IS NULL`,
      [patientId],
    );
    const user = userResult.rows[0];
    if (!user) return reply.code(404).send({ error: "not_found" });

    const now = deps.clock.now();
    let timeZone = user.timezone;
    let todayDate: string;
    try {
      todayDate = localDateAt(timeZone, now);
    } catch {
      timeZone = "UTC";
      todayDate = localDateAt(timeZone, now);
    }

    const rowsRes = await deps.pool.query<{ local_date: string; status: string }>(
      `SELECT ((d.scheduled_time AT TIME ZONE $2::text)::date)::text AS local_date,
              d.status
         FROM dose_events d
         JOIN schedules s ON s.id = d.schedule_id
         JOIN medicines m ON m.id = s.medicine_id
        WHERE m.patient_id = $1
          AND m.deleted_at IS NULL
          AND s.frequency = 'daily'
          AND d.status <> 'cancelled'
          AND (d.scheduled_time AT TIME ZONE $2::text)::date BETWEEN ($3::date - 6) AND $3::date
        ORDER BY d.scheduled_time`,
      [patientId, timeZone, todayDate],
    );

    return reply.send(buildWeeklyAdherence(todayDate, rowsRes.rows));
  });
}
