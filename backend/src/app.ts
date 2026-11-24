import Fastify, { type FastifyInstance } from "fastify";
import rateLimit from "@fastify/rate-limit";
import type { AppDeps } from "./types.js";
import { registerAuthRoutes } from "./auth/routes.js";
import { registerTelegramRoutes } from "./telegram/routes.js";
import { registerCaregiverRoutes } from "./caregiver/routes.js";
import { registerMedicineRoutes } from "./medicines/routes.js";
import { registerDoseRoutes } from "./doses/routes.js";
import { registerReminderRoutes } from "./doses/reminders.js";

export const APP_VERSION = "0.1.0";

/**
 * Builds the Fastify app with all routes. Nothing connects to the database until a route runs,
 * so /health works without a database.
 */
export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });

  // QStash signs the original request bytes. Preserve them while keeping Fastify's normal JSON
  // parsing behavior for the Telegram webhook and other JSON routes.
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (request, body, done) => {
    request.rawBody = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf8");
    try {
      done(
        null,
        request.rawBody.length === 0 ? undefined : JSON.parse(request.rawBody.toString("utf8")),
      );
    } catch (error) {
      done(error as Error);
    }
  });

  await app.register(rateLimit, { global: false });

  app.get("/health", async () => ({ status: "ok", version: APP_VERSION }));

  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: "not_found" }));

  await registerAuthRoutes(app, deps);
  await registerTelegramRoutes(app, deps);
  await registerCaregiverRoutes(app, deps);
  await registerMedicineRoutes(app, deps);
  await registerDoseRoutes(app, deps);
  await registerReminderRoutes(app, deps);

  return app;
}
