// MediAlert backend entry point.

import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { systemClock } from "./clock.js";
import { createPool } from "./db.js";
import { createTelegramClient } from "./telegram/client.js";

export const APP_NAME = "MediAlert";

function getPort(): number {
  const port = Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("PORT must be an integer between 1 and 65535");
  }
  return port;
}

async function start(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  let app: FastifyInstance | undefined;

  try {
    app = await buildApp({
      pool,
      config,
      clock: systemClock,
      telegram: createTelegramClient(config.telegramBotToken),
    });

    const port = getPort();
    const host = process.env.HOST ?? "0.0.0.0";
    await app.listen({ port, host });
    console.log(`${APP_NAME} backend listening on ${host}:${port}`);
  } catch (error) {
    try {
      if (app) await app.close();
    } finally {
      await pool.end();
    }
    throw error;
  }

  if (!app) throw new Error("Fastify app failed to initialize");
  const runningApp = app;
  let shuttingDown = false;

  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`${APP_NAME} backend shutting down (${signal})`);
    try {
      await runningApp.close();
    } finally {
      await pool.end();
    }
  };

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void shutdown(signal).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "Unknown error";
        console.error(`${APP_NAME} backend shutdown failed: ${message}`);
        process.exitCode = 1;
      });
    });
  }
}

void start().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown error";
  console.error(`${APP_NAME} backend failed to start: ${message}`);
  process.exitCode = 1;
});
