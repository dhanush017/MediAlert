import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";
import { buildApp } from "../app.js";
import type { Config } from "../config.js";
import { FakeTelegramClient } from "../telegram/client.js";

const config: Config = {
  databaseUrl: "postgres://unused:unused@127.0.0.1:1/unused",
  jwtSecret: "test-only-secret-long-enough-for-auth-rate-limit",
  telegramBotToken: "",
  telegramWebhookSecret: "",
  telegramBotUsername: "MediAlertTestBot",
  loginRateLimitPerMinute: 2,
  prescriptionScanRateLimitPerMinute: 5,
  qstashEndpointUrl: "",
  qstashCurrentSigningKey: "",
  qstashNextSigningKey: "",
};

test("registration, login, and refresh routes are rate-limited", async () => {
  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 1 });
  const app = await buildApp({
    pool,
    config,
    clock: { now: () => new Date("2026-12-28T12:00:00.000Z") },
    telegram: new FakeTelegramClient(),
  });

  try {
    for (const url of ["/auth/register", "/auth/login", "/auth/refresh"]) {
      for (let attempt = 0; attempt < config.loginRateLimitPerMinute; attempt += 1) {
        const response = await app.inject({ method: "POST", url, payload: {} });
        assert.equal(response.statusCode, 400, `${url} attempt ${attempt + 1}`);
      }
      const limited = await app.inject({ method: "POST", url, payload: {} });
      assert.equal(limited.statusCode, 429, `${url} should rate-limit the third request`);
    }
  } finally {
    await app.close();
    await pool.end();
  }
});
