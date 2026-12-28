import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../types.js";
import { authenticate } from "../auth/middleware.js";

export async function registerPrescriptionRoutes(
  app: FastifyInstance,
  deps: AppDeps,
): Promise<void> {
  app.post(
    "/prescriptions/scan",
    {
      preHandler: authenticate(deps),
      config: {
        rateLimit: {
          max: deps.config.prescriptionScanRateLimitPerMinute,
          timeWindow: "1 minute",
        },
      },
    },
    async (_request, reply) => reply.code(503).send({ error: "scan_not_configured" }),
  );
}
