import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../types.js";
import { authenticate } from "../auth/middleware.js";
import { writeAudit } from "../audit.js";
import { withTransaction } from "../db.js";
import { hasCurrentConsent } from "../telegram/handler.js";

interface MedicineBody {
  name: string;
  dosage?: string;
  notes?: string;
}

interface ScheduleBody {
  timesLocal: string[];
  frequency: "daily";
  startsOn: string;
  endsOn?: string;
}

interface MedicineRow {
  id: string;
  name: string;
  dosage: string | null;
  notes: string | null;
}

interface ScheduleRow {
  id: string;
  medicine_id: string;
  times_local: string[];
  frequency: string;
  starts_on: string;
  ends_on: string | null;
}

const idParams = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", format: "uuid" } },
} as const;

const medicineBody = {
  type: "object",
  required: ["name"],
  additionalProperties: false,
  properties: {
    name: { type: "string", minLength: 1, maxLength: 120 },
    dosage: { type: "string", maxLength: 60 },
    notes: { type: "string", maxLength: 500 },
  },
} as const;

const scheduleBody = {
  type: "object",
  required: ["timesLocal", "frequency", "startsOn"],
  additionalProperties: false,
  properties: {
    timesLocal: {
      type: "array",
      minItems: 1,
      maxItems: 8,
      uniqueItems: true,
      items: { type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" },
    },
    frequency: { type: "string", enum: ["daily"] },
    startsOn: { type: "string", format: "date" },
    endsOn: { type: "string", format: "date" },
  },
} as const;

function toMedicine(row: MedicineRow) {
  return { id: row.id, name: row.name, dosage: row.dosage, notes: row.notes };
}

function toSchedule(row: ScheduleRow) {
  return {
    id: row.id,
    medicineId: row.medicine_id,
    timesLocal: row.times_local,
    frequency: row.frequency,
    startsOn: row.starts_on,
    endsOn: row.ends_on,
  };
}

export async function registerMedicineRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const auth = { preHandler: authenticate(deps) };

  app.post<{ Body: MedicineBody }>(
    "/medicines",
    { ...auth, schema: { body: medicineBody } },
    async (request, reply) => {
      const userId = request.userId!;
      if (!(await hasCurrentConsent(deps.pool, userId))) {
        return reply.code(403).send({ error: "consent_required" });
      }

      const body = request.body;
      const medicine = await withTransaction(deps.pool, async (client) => {
        const inserted = await client.query<MedicineRow>(
          `INSERT INTO medicines (patient_id, name, dosage, notes)
           VALUES ($1, $2, $3, $4)
           RETURNING id, name, dosage, notes`,
          [userId, body.name, body.dosage ?? null, body.notes ?? null],
        );
        const row = inserted.rows[0]!;
        // The audit row records the id only. Medicine names are health data and stay out of the log.
        await writeAudit(client, {
          actorUserId: userId,
          action: "medicine_created",
          targetTable: "medicines",
          targetId: row.id,
          newState: { id: row.id },
          source: "web",
        });
        return row;
      });
      return reply.code(201).send(toMedicine(medicine));
    },
  );

  app.get("/medicines", auth, async (request, reply) => {
    const result = await deps.pool.query<MedicineRow>(
      `SELECT id, name, dosage, notes FROM medicines
        WHERE patient_id = $1 AND deleted_at IS NULL
        ORDER BY created_at`,
      [request.userId],
    );
    return reply.send({ medicines: result.rows.map(toMedicine) });
  });

  app.post<{ Params: { id: string }; Body: ScheduleBody }>(
    "/medicines/:id/schedules",
    { ...auth, schema: { params: idParams, body: scheduleBody } },
    async (request, reply) => {
      const userId = request.userId!;
      if (!(await hasCurrentConsent(deps.pool, userId))) {
        return reply.code(403).send({ error: "consent_required" });
      }

      const body = request.body;
      if (body.endsOn !== undefined && body.endsOn < body.startsOn) {
        return reply.code(400).send({ error: "invalid_dates" });
      }

      const result = await withTransaction(deps.pool, async (client) => {
        const owned = await client.query<{ id: string }>(
          `SELECT id FROM medicines
            WHERE id = $1 AND patient_id = $2 AND deleted_at IS NULL FOR UPDATE`,
          [request.params.id, userId],
        );
        if (owned.rows.length === 0) return null;

        const inserted = await client.query<ScheduleRow>(
          `INSERT INTO schedules (medicine_id, times_local, frequency, starts_on, ends_on)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, medicine_id, times_local, frequency,
                     starts_on::text AS starts_on, ends_on::text AS ends_on`,
          [request.params.id, body.timesLocal, body.frequency, body.startsOn, body.endsOn ?? null],
        );
        const row = inserted.rows[0]!;
        await writeAudit(client, {
          actorUserId: userId,
          action: "schedule_created",
          targetTable: "schedules",
          targetId: row.id,
          newState: { medicine_id: row.medicine_id, frequency: row.frequency },
          source: "web",
        });
        return row;
      });

      if (!result) return reply.code(404).send({ error: "not_found" });
      return reply.code(201).send(toSchedule(result));
    },
  );

  app.get<{ Params: { id: string } }>(
    "/medicines/:id/schedules",
    { ...auth, schema: { params: idParams } },
    async (request, reply) => {
      const result = await deps.pool.query<ScheduleRow>(
        `SELECT s.id, s.medicine_id, s.times_local, s.frequency,
                s.starts_on::text AS starts_on, s.ends_on::text AS ends_on
           FROM schedules s
           JOIN medicines m ON m.id = s.medicine_id
          WHERE s.medicine_id = $1 AND m.patient_id = $2 AND m.deleted_at IS NULL
          ORDER BY s.created_at`,
        [request.params.id, request.userId],
      );
      return reply.send({ schedules: result.rows.map(toSchedule) });
    },
  );
}
