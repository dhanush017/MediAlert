import type { FastifyInstance } from "fastify";
import type { AppDeps } from "../types.js";
import type { UserRole } from "../types.js";
import { authenticate } from "./middleware.js";
import { writeAudit } from "../audit.js";
import { withTransaction } from "../db.js";
import { hashPassword, verifyPassword } from "./hash.js";
import { hashToken, newRefreshToken, refreshExpiry, signAccessToken } from "./tokens.js";
import { CONSENT_TYPE, CONSENT_VERSION } from "../telegram/consent.js";

interface Credentials {
  email: string;
  password: string;
  timezone?: string;
  role?: UserRole;
}

export type { UserRole } from "../types.js";

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: string;
  timezone: string;
  telegram_chat_id: string | null;
}

const credentialsSchema = {
  type: "object",
  required: ["email", "password"],
  additionalProperties: false,
  properties: {
    email: { type: "string", format: "email", maxLength: 254 },
    password: { type: "string", minLength: 12, maxLength: 200 },
    timezone: { type: "string", minLength: 1, maxLength: 64 },
    role: { type: "string", enum: ["patient", "caregiver", "both"] },
  },
} as const;

const loginSchema = {
  type: "object",
  required: ["email", "password"],
  additionalProperties: false,
  properties: {
    email: { type: "string", maxLength: 254 },
    password: { type: "string", maxLength: 200 },
  },
} as const;

const refreshSchema = {
  type: "object",
  required: ["refreshToken"],
  additionalProperties: false,
  properties: { refreshToken: { type: "string", minLength: 1, maxLength: 200 } },
} as const;

function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

async function issueTokens(deps: AppDeps, userId: string) {
  const now = deps.clock.now();
  const refreshToken = newRefreshToken();
  await deps.pool.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`,
    [userId, hashToken(refreshToken), refreshExpiry(now)],
  );
  return {
    accessToken: await signAccessToken(userId, deps.config.jwtSecret, now),
    refreshToken,
  };
}

export async function registerAuthRoutes(app: FastifyInstance, deps: AppDeps): Promise<void> {
  const loginRateLimit = {
    rateLimit: { max: deps.config.loginRateLimitPerMinute, timeWindow: "1 minute" },
  };

  app.post<{ Body: Credentials }>(
    "/auth/register",
    { schema: { body: credentialsSchema }, config: loginRateLimit },
    async (request, reply) => {
      if (request.body.timezone && !isValidTimeZone(request.body.timezone)) {
        return reply.code(400).send({ error: "invalid_timezone" });
      }

      const email = request.body.email.trim().toLowerCase();
      const passwordHash = await hashPassword(request.body.password);

      const userId = await withTransaction(deps.pool, async (client) => {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO users (email, password_hash, role, timezone)
           VALUES ($1, $2, $4, COALESCE($3, 'Asia/Kolkata'))
           ON CONFLICT (email) DO NOTHING
           RETURNING id`,
          [email, passwordHash, request.body.timezone ?? null, request.body.role ?? "patient"],
        );
        const id = inserted.rows[0]?.id;
        if (!id) return null;
        await writeAudit(client, {
          actorUserId: id,
          action: "user_registered",
          targetTable: "users",
          targetId: id,
          newState: { email_domain: email.split("@")[1] },
          source: "web",
        });
        return id;
      });

      if (!userId) return reply.code(409).send({ error: "email_taken" });
      return reply.code(201).send(await issueTokens(deps, userId));
    },
  );

  app.post<{ Body: Credentials }>(
    "/auth/login",
    { schema: { body: loginSchema }, config: loginRateLimit },
    async (request, reply) => {
      const result = await deps.pool.query<UserRow>(
        `SELECT id, email, password_hash, role, timezone, telegram_chat_id
           FROM users WHERE email = $1 AND deleted_at IS NULL`,
        [request.body.email.trim().toLowerCase()],
      );
      const user = result.rows[0];
      const ok = user ? await verifyPassword(request.body.password, user.password_hash) : false;
      if (!user || !ok) return reply.code(401).send({ error: "invalid_credentials" });

      return reply.send(await issueTokens(deps, user.id));
    },
  );

  app.post<{ Body: { refreshToken: string } }>(
    "/auth/refresh",
    { schema: { body: refreshSchema } },
    async (request, reply) => {
      const now = deps.clock.now();
      const hash = hashToken(request.body.refreshToken);

      const rotated = await withTransaction(deps.pool, async (client) => {
        const found = await client.query<{
          id: string;
          user_id: string;
          expires_at: Date;
          revoked_at: Date | null;
        }>(
          `SELECT rt.id, rt.user_id, rt.expires_at, rt.revoked_at
             FROM refresh_tokens rt
             JOIN users u ON u.id = rt.user_id AND u.deleted_at IS NULL
            WHERE rt.token_hash = $1 FOR UPDATE OF rt`,
          [hash],
        );
        const row = found.rows[0];
        if (!row) return { status: "invalid" as const };

        if (row.revoked_at) {
          // A revoked token being presented again suggests theft. Revoke every session for this user.
          await client.query(
            `UPDATE refresh_tokens SET revoked_at = $2
             WHERE user_id = $1 AND revoked_at IS NULL`,
            [row.user_id, now],
          );
          return { status: "reused" as const };
        }
        if (row.expires_at <= now) return { status: "invalid" as const };

        await client.query(`UPDATE refresh_tokens SET revoked_at = $2 WHERE id = $1`, [
          row.id,
          now,
        ]);
        return { status: "ok" as const, userId: row.user_id };
      });

      if (rotated.status !== "ok") return reply.code(401).send({ error: "invalid_refresh_token" });
      return reply.send(await issueTokens(deps, rotated.userId));
    },
  );

  app.post<{ Body: { refreshToken: string } }>(
    "/auth/logout",
    { schema: { body: refreshSchema } },
    async (request, reply) => {
      await deps.pool.query(
        `UPDATE refresh_tokens SET revoked_at = $2 WHERE token_hash = $1 AND revoked_at IS NULL`,
        [hashToken(request.body.refreshToken), deps.clock.now()],
      );
      return reply.code(204).send();
    },
  );

  app.get("/me", { preHandler: authenticate(deps) }, async (request, reply) => {
    const result = await deps.pool.query<{
      id: string;
      email: string;
      role: string;
      timezone: string;
      telegram_chat_id: string | null;
      consent_version: string | null;
    }>(
      `SELECT u.id, u.email, u.role, u.timezone, u.telegram_chat_id,
              (SELECT c.version FROM consents c
                WHERE c.user_id = u.id AND c.consent_type = 'bot_terms' AND c.version = $2
                LIMIT 1) AS consent_version
         FROM users u WHERE u.id = $1 AND u.deleted_at IS NULL`,
      [request.userId, CONSENT_VERSION],
    );
    const user = result.rows[0];
    if (!user) return reply.code(401).send({ error: "unauthorized" });

    return reply.send({
      id: user.id,
      email: user.email,
      role: user.role,
      timezone: user.timezone,
      telegramLinked: user.telegram_chat_id !== null,
      consentGiven: user.consent_version !== null,
    });
  });

  app.patch<{ Body: { role: UserRole } }>(
    "/me/role",
    {
      preHandler: authenticate(deps),
      schema: {
        body: {
          type: "object",
          required: ["role"],
          additionalProperties: false,
          properties: { role: { type: "string", enum: ["patient", "caregiver", "both"] } },
        },
      },
    },
    async (request, reply) => {
      const result = await withTransaction(deps.pool, async (client) => {
        const previous = request.userRole!;
        if (previous === request.body.role) return false;
        await client.query(`UPDATE users SET role = $2 WHERE id = $1`, [
          request.userId,
          request.body.role,
        ]);
        await writeAudit(client, {
          actorUserId: request.userId!,
          action: "user_role_changed",
          targetTable: "users",
          targetId: request.userId!,
          previousState: { role: previous },
          newState: { role: request.body.role },
          source: "web",
        });
        return true;
      });
      return reply.send({ role: request.body.role, changed: result });
    },
  );

  app.post("/me/consent", { preHandler: authenticate(deps) }, async (request, reply) => {
    const userId = request.userId!;
    await withTransaction(deps.pool, async (client) => {
      const existing = await client.query(
        `SELECT 1 FROM consents WHERE user_id = $1 AND consent_type = $2 AND version = $3 LIMIT 1`,
        [userId, CONSENT_TYPE, CONSENT_VERSION],
      );
      if ((existing.rowCount ?? 0) > 0) return;
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO consents (user_id, consent_type, version) VALUES ($1, $2, $3) RETURNING id`,
        [userId, CONSENT_TYPE, CONSENT_VERSION],
      );
      await writeAudit(client, {
        actorUserId: userId,
        action: "consent_recorded",
        targetTable: "consents",
        targetId: inserted.rows[0]!.id,
        newState: { consent_type: CONSENT_TYPE, version: CONSENT_VERSION },
        source: "web",
      });
    });
    return reply.send({ consentGiven: true });
  });
}
