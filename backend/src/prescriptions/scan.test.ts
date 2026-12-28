import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";
import { buildApp } from "../app.js";
import { loadConfig } from "../config.js";
import { signAccessToken } from "../auth/tokens.js";
import { FakeTelegramClient } from "../telegram/client.js";

test("scan remains disabled without an Ollama URL and never tries localhost", async () => {
  const config = loadConfig({
    DATABASE_URL: "postgres://unused:unused@127.0.0.1:1/unused",
    JWT_SECRET: "test-only-secret-long-enough-for-scan-test",
    NODE_ENV: "production",
    PRESCRIPTION_SCAN_RATE_LIMIT_PER_MINUTE: "2",
  });
  assert.equal("ollamaUrl" in config, false);

  const pool = {
    query: async () => ({ rows: [{ role: "patient" }], rowCount: 1 }),
  } as unknown as pg.Pool;
  const now = new Date("2026-12-28T12:00:00.000Z");
  const token = await signAccessToken(
    "00000000-0000-4000-8000-000000000001",
    config.jwtSecret,
    now,
  );
  const app = await buildApp({
    pool,
    config,
    clock: { now: () => now },
    telegram: new FakeTelegramClient(),
  });
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error("scan must not make a network request");
  };

  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await app.inject({
        method: "POST",
        url: "/prescriptions/scan",
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(response.statusCode, 503);
      assert.deepEqual(response.json(), { error: "scan_not_configured" });
    }
    const limited = await app.inject({
      method: "POST",
      url: "/prescriptions/scan",
      headers: { authorization: `Bearer ${token}` },
    });
    assert.equal(limited.statusCode, 429);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    await app.close();
  }
});
