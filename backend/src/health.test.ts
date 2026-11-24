import { test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { buildApp } from "./app.js";
import type { Config } from "./config.js";
import { FakeTelegramClient } from "./telegram/client.js";

const config: Config = {
  databaseUrl: "postgres://unused:unused@127.0.0.1:1/unused",
  jwtSecret: "test-only-secret-long-enough-for-health-test",
  telegramBotToken: "",
  telegramWebhookSecret: "",
  telegramBotUsername: "MediAlertTestBot",
  loginRateLimitPerMinute: 10,
  qstashEndpointUrl: "",
  qstashCurrentSigningKey: "",
  qstashNextSigningKey: "",
};

test("GET /health returns 200 without a database connection", async () => {
  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 1 });
  const app = await buildApp({
    pool,
    config,
    clock: { now: () => new Date() },
    telegram: new FakeTelegramClient(),
  });

  try {
    const response = await app.inject({ method: "GET", url: "/health" });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), { status: "ok", version: "0.1.0" });
  } finally {
    await app.close();
    await pool.end();
  }
});

test("unknown routes return 404 from the Fastify app", async () => {
  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 1 });
  const app = await buildApp({
    pool,
    config,
    clock: { now: () => new Date() },
    telegram: new FakeTelegramClient(),
  });

  try {
    const response = await app.inject({ method: "GET", url: "/nope" });
    assert.equal(response.statusCode, 404);
    assert.deepEqual(response.json(), { error: "not_found" });
  } finally {
    await app.close();
    await pool.end();
  }
});
