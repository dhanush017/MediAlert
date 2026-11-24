import type { FastifyReply, FastifyRequest } from "fastify";
import type { AppDeps, UserRole } from "../types.js";
import { verifyAccessToken } from "./tokens.js";

export function authenticate(deps: AppDeps) {
  return async function (request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const header = request.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    const userId = token
      ? await verifyAccessToken(token, deps.config.jwtSecret, deps.clock.now())
      : null;
    if (!userId) {
      await reply.code(401).send({ error: "unauthorized" });
      return;
    }
    const activeUser = await deps.pool.query<{ role: UserRole }>(
      `SELECT role FROM users WHERE id = $1 AND deleted_at IS NULL`,
      [userId],
    );
    const role = activeUser.rows[0]?.role;
    if (!role) {
      await reply.code(401).send({ error: "unauthorized" });
      return;
    }
    request.userId = userId;
    request.userRole = role;
  };
}

export function requireRole(deps: AppDeps, ...roles: UserRole[]) {
  const auth = authenticate(deps);
  return async function (request: FastifyRequest, reply: FastifyReply): Promise<void> {
    await auth(request, reply);
    if (reply.sent) return;
    if (!roles.includes(request.userRole as UserRole)) {
      await reply.code(403).send({ error: "forbidden" });
    }
  };
}
