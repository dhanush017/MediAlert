import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../types.js";
import { authenticate } from "../auth/middleware.js";
import { createLinkCode, TELEGRAM_LINK_TTL_MINUTES } from "../link-codes.js";
import { handleUpdate, type TelegramUpdate } from "./handler.js";

function secretMatches(received: unknown, expected: string): boolean {
  if (typeof received !== "string" || expected === "") return false;
  const a = Buffer.from(received);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function registerTelegramRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  app.post("/telegram/link-codes", { preHandler: authenticate(deps) }, async (request, reply) => {
    const expiresAt = new Date(deps.clock.now().getTime() + TELEGRAM_LINK_TTL_MINUTES * 60 * 1000);
    const code = await createLinkCode(deps.pool, request.userId!, "telegram_link", expiresAt);
    return reply.code(201).send({
      code,
      link: `https://t.me/${deps.config.telegramBotUsername}?start=${code}`,
      expiresAt: expiresAt.toISOString(),
    });
  });

  app.post("/telegram/webhook", async (request, reply) => {
    const header = request.headers["x-telegram-bot-api-secret-token"];
    if (!secretMatches(header, deps.config.telegramWebhookSecret)) {
      return reply.code(401).send({ error: "unauthorized" });
    }

    const update = request.body as TelegramUpdate | undefined;
    if (!update || typeof update.update_id !== "number") {
      return reply.code(400).send({ error: "invalid_update" });
    }

    const chatId = update.message?.chat.id ?? update.callback_query?.message?.chat.id ?? 0;
    const stored = await deps.pool.query<{ id: string }>(
      `INSERT INTO inbound_messages (telegram_update_id, chat_id, payload)
       VALUES ($1, $2, $3)
       ON CONFLICT (telegram_update_id) DO NOTHING
       RETURNING id`,
      [update.update_id, chatId, JSON.stringify(update)],
    );
    if ((stored.rowCount ?? 0) === 0) {
      // Telegram redelivered an update we already stored. Acknowledge it without processing again.
      return reply.code(200).send({ ok: true, duplicate: true });
    }

    try {
      await handleUpdate(update, { pool: deps.pool, telegram: deps.telegram, clock: deps.clock });
      await deps.pool.query(`UPDATE inbound_messages SET processed_at = $2 WHERE id = $1`, [
        stored.rows[0]!.id,
        deps.clock.now(),
      ]);
    } catch (err) {
      // Log only the update id and error type. Message text and chat IDs stay out of logs.
      request.log.error(
        { updateId: update.update_id, errorName: (err as Error).name },
        "update failed",
      );
    }

    return reply.code(200).send({ ok: true });
  });
}
