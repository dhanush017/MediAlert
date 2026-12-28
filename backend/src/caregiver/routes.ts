import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../types.js";
import { authenticate } from "../auth/middleware.js";
import { writeAudit } from "../audit.js";
import { withTransaction } from "../db.js";
import { buildWeeklyAdherence, localDateAt } from "../doses/events.js";
import { CAREGIVER_INVITE_TTL_HOURS, createLinkCode } from "../link-codes.js";

interface LinkRow {
  id: string;
  caregiver_id: string;
  status: string;
}

const idParams = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", format: "uuid" } },
} as const;

const patientIdParams = {
  type: "object",
  required: ["patientId"],
  properties: { patientId: { type: "string", format: "uuid" } },
} as const;

type TransitionResult =
  { code: 200; status: string } | { code: 404 } | { code: 409; status: string };

/** Moves one of the patient's caregiver links to a new status, if its current status allows it. */
async function transitionLink(
  deps: AppDeps,
  patientId: string,
  linkId: string,
  allowedFrom: string[],
  to: "active" | "revoked",
  action: string,
): Promise<TransitionResult> {
  return withTransaction(deps.pool, async (client): Promise<TransitionResult> => {
    const found = await client.query<LinkRow>(
      `SELECT id, caregiver_id, status FROM caregiver_links
        WHERE id = $1 AND patient_id = $2 FOR UPDATE`,
      [linkId, patientId],
    );
    const row = found.rows[0];
    if (!row) return { code: 404 };
    if (!allowedFrom.includes(row.status)) return { code: 409, status: row.status };

    await client.query(`UPDATE caregiver_links SET status = $2, updated_at = $3 WHERE id = $1`, [
      linkId,
      to,
      deps.clock.now(),
    ]);
    await writeAudit(client, {
      actorUserId: patientId,
      action,
      targetTable: "caregiver_links",
      targetId: linkId,
      previousState: { status: row.status },
      newState: { status: to },
      source: "web",
    });
    return { code: 200, status: to };
  });
}

export async function registerCaregiverRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const auth = { preHandler: authenticate(deps) };

  app.post("/caregiver-invites", auth, async (request, reply) => {
    const expiresAt = new Date(
      deps.clock.now().getTime() + CAREGIVER_INVITE_TTL_HOURS * 60 * 60 * 1000,
    );
    const code = await createLinkCode(deps.pool, request.userId!, "caregiver_invite", expiresAt);
    return reply.code(201).send({
      code,
      link: `https://t.me/${deps.config.telegramBotUsername}?start=${code}`,
      expiresAt: expiresAt.toISOString(),
    });
  });

  app.get("/caregiver-links", auth, async (request, reply) => {
    const result = await deps.pool.query<{
      id: string;
      caregiver_id: string;
      status: string;
      email: string | null;
    }>(
      `SELECT cl.id, cl.caregiver_id, cl.status, u.email
         FROM caregiver_links cl
         LEFT JOIN users u ON u.id = cl.caregiver_id
        WHERE cl.patient_id = $1
        ORDER BY cl.created_at DESC`,
      [request.userId],
    );
    return reply.send({
      links: result.rows.map((row) => ({
        id: row.id,
        caregiverId: row.caregiver_id,
        caregiverEmail: row.email,
        status: row.status,
      })),
    });
  });

  app.post<{ Params: { id: string } }>(
    "/caregiver-links/:id/approve",
    { ...auth, schema: { params: idParams } },
    async (request, reply) => {
      const result = await transitionLink(
        deps,
        request.userId!,
        request.params.id,
        ["pending"],
        "active",
        "caregiver_link_approved",
      );
      if (result.code === 404) return reply.code(404).send({ error: "not_found" });
      if (result.code === 409) {
        return reply.code(409).send({ error: "invalid_status", status: result.status });
      }
      return reply.send({ id: request.params.id, status: result.status });
    },
  );

  app.post<{ Params: { id: string } }>(
    "/caregiver-links/:id/revoke",
    { ...auth, schema: { params: idParams } },
    async (request, reply) => {
      const result = await transitionLink(
        deps,
        request.userId!,
        request.params.id,
        ["pending", "active"],
        "revoked",
        "caregiver_link_revoked",
      );
      if (result.code === 404) return reply.code(404).send({ error: "not_found" });
      if (result.code === 409) {
        return reply.code(409).send({ error: "invalid_status", status: result.status });
      }
      return reply.send({ id: request.params.id, status: result.status });
    },
  );

  app.get("/caregiver/patients", auth, async (request, reply) => {
    const result = await deps.pool.query<{
      link_id: string;
      patient_id: string;
      email: string | null;
      status: string;
    }>(
      `SELECT cl.id AS link_id, cl.patient_id, u.email, cl.status
         FROM caregiver_links cl
         JOIN users u ON u.id = cl.patient_id
        WHERE cl.caregiver_id = $1
          AND cl.status = 'active'
          AND u.deleted_at IS NULL
        ORDER BY cl.created_at DESC`,
      [request.userId],
    );

    return reply.send({
      patients: result.rows.map((row) => ({
        id: row.patient_id,
        email: row.email,
        name: row.email ? row.email.split("@")[0] : null,
        linkId: row.link_id,
        status: row.status,
      })),
    });
  });

  app.get<{ Params: { patientId: string } }>(
    "/caregiver/patients/:patientId/summary",
    { ...auth, schema: { params: patientIdParams } },
    async (request, reply) => {
      const caregiverId = request.userId!;
      const { patientId } = request.params;

      const linkCheck = await deps.pool.query<{
        email: string | null;
        timezone: string;
      }>(
        `SELECT u.email, u.timezone
           FROM caregiver_links cl
           JOIN users u ON u.id = cl.patient_id
          WHERE cl.caregiver_id = $1
            AND cl.patient_id = $2
            AND cl.status = 'active'
            AND u.deleted_at IS NULL
          LIMIT 1`,
        [caregiverId, patientId],
      );

      const patient = linkCheck.rows[0];
      if (!patient) {
        return reply.code(403).send({ error: "forbidden" });
      }

      const now = deps.clock.now();
      let timeZone = patient.timezone;
      let todayDate: string;
      try {
        todayDate = localDateAt(timeZone, now);
      } catch {
        timeZone = "UTC";
        todayDate = localDateAt(timeZone, now);
      }

      const [todayDosesRes, weeklyDosesRes, medicinesRes, schedulesRes, alertsRes] =
        await Promise.all([
          deps.pool.query<{
            id: string;
            medicine_id: string;
            medicine_name: string;
            dosage: string | null;
            scheduled_time: Date;
            status: string;
            resolved_at: Date | null;
          }>(
            `SELECT d.id, m.id AS medicine_id, m.name AS medicine_name, m.dosage,
                    d.scheduled_time, d.status, d.resolved_at
               FROM dose_events d
               JOIN schedules s ON s.id = d.schedule_id
               JOIN medicines m ON m.id = s.medicine_id
              WHERE m.patient_id = $1
                AND m.deleted_at IS NULL
                AND s.frequency = 'daily'
                AND d.status <> 'cancelled'
                AND (d.scheduled_time AT TIME ZONE $2::text)::date = $3::date
              ORDER BY d.scheduled_time, m.name`,
            [patientId, timeZone, todayDate],
          ),
          deps.pool.query<{
            local_date: string;
            status: string;
          }>(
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
          ),
          deps.pool.query<{
            id: string;
            name: string;
            dosage: string | null;
            notes: string | null;
          }>(
            `SELECT id, name, dosage, notes
               FROM medicines
              WHERE patient_id = $1 AND deleted_at IS NULL
              ORDER BY created_at`,
            [patientId],
          ),
          deps.pool.query<{
            id: string;
            medicine_id: string;
            times_local: string[];
            frequency: string;
            starts_on: string;
            ends_on: string | null;
          }>(
            `SELECT s.id, s.medicine_id, s.times_local, s.frequency,
                    s.starts_on::text AS starts_on, s.ends_on::text AS ends_on
               FROM schedules s
               JOIN medicines m ON m.id = s.medicine_id
              WHERE m.patient_id = $1 AND m.deleted_at IS NULL
              ORDER BY s.created_at`,
            [patientId],
          ),
          deps.pool.query<{
            id: string;
            medicine_id: string;
            medicine_name: string;
            kind: string;
            opened_at: Date;
            notified_at: Date | null;
          }>(
            `SELECT a.id, a.medicine_id, m.name AS medicine_name, a.kind, a.opened_at, a.notified_at
               FROM alerts a
               JOIN medicines m ON m.id = a.medicine_id
              WHERE a.patient_id = $1 AND a.closed_at IS NULL AND m.deleted_at IS NULL
              ORDER BY a.opened_at DESC`,
            [patientId],
          ),
        ]);

      const weeklyAdherence = buildWeeklyAdherence(todayDate, weeklyDosesRes.rows);

      const schedulesByMedicine = new Map<
        string,
        {
          id: string;
          timesLocal: string[];
          frequency: string;
          startsOn: string;
          endsOn: string | null;
        }[]
      >();
      for (const s of schedulesRes.rows) {
        const list = schedulesByMedicine.get(s.medicine_id) ?? [];
        list.push({
          id: s.id,
          timesLocal: s.times_local,
          frequency: s.frequency,
          startsOn: s.starts_on,
          endsOn: s.ends_on,
        });
        schedulesByMedicine.set(s.medicine_id, list);
      }

      return reply.send({
        patient: {
          id: patientId,
          email: patient.email,
          name: patient.email ? patient.email.split("@")[0] : null,
          timezone: patient.timezone,
        },
        date: todayDate,
        todayDoses: todayDosesRes.rows.map((row) => ({
          id: row.id,
          medicineId: row.medicine_id,
          medicineName: row.medicine_name,
          dosage: row.dosage,
          scheduledAt: row.scheduled_time.toISOString(),
          status: row.status,
          resolvedAt: row.resolved_at?.toISOString() ?? null,
        })),
        weeklyAdherence,
        activeMedicines: medicinesRes.rows.map((med) => ({
          id: med.id,
          name: med.name,
          dosage: med.dosage,
          notes: med.notes,
          schedules: schedulesByMedicine.get(med.id) ?? [],
        })),
        openAlerts: alertsRes.rows.map((alert) => ({
          id: alert.id,
          medicineId: alert.medicine_id,
          medicineName: alert.medicine_name,
          kind: alert.kind,
          openedAt: alert.opened_at.toISOString(),
          notifiedAt: alert.notified_at?.toISOString() ?? null,
        })),
      });
    },
  );
}
