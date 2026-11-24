import type pg from "pg";
import type { Config } from "./config.js";
import type { Clock } from "./clock.js";
import type { TelegramClient } from "./telegram/client.js";

export interface AppDeps {
  pool: pg.Pool;
  config: Config;
  clock: Clock;
  telegram: TelegramClient;
}

export type UserRole = "patient" | "caregiver" | "both";

declare module "fastify" {
  interface FastifyRequest {
    userId?: string;
    userRole?: string;
    rawBody?: Buffer;
  }
}
