import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../types.js";
import { authenticate } from "../auth/middleware.js";
import { writeAudit } from "../audit.js";
import { withTransaction } from "../db.js";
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
}
