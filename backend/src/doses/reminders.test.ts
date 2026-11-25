import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import pg from "pg";
import { SignJWT } from "jose";
import { buildApp } from "../app.js";
import type { Config } from "../config.js";
import { FakeTelegramClient } from "../telegram/client.js";
import { localDateAt } from "./events.js";

const databaseUrl = process.env.DATABASE_URL;
const skip = databaseUrl ? false : "DATABASE_URL not set; see backend/.env";
const endpointUrl = "https://medialert.test/api/process-reminders";
const signingKey = "scheduler-test-signing-key-long-enough-for-hs256";
const clockNow = new Date("2026-11-25T05:00:00.000Z");

/** Presents the API one outer transaction and maps its internal transactions to savepoints. */
function createRollbackPool(client: pg.PoolClient): pg.Pool {
  let savepointId = 0;
  return {
    query: (text: string, values?: unknown[]) => client.query(text, values as never),
    connect: async () => {
      const savepoints: string[] = [];
      return {
        query: async (text: string, values?: unknown[]) => {
          const command = text.trim().toUpperCase();
          if (command === "BEGIN") {
            const name = "scheduler_savepoint_" + ++savepointId;
            savepoints.push(name);
            return client.query("SAVEPOINT " + name);
          }
          const name = savepoints.at(-1);
          if (command === "COMMIT" && name) {
            savepoints.pop();
            return client.query("RELEASE SAVEPOINT " + name);
          }
          if (command === "ROLLBACK" && name) {
            savepoints.pop();
            await client.query("ROLLBACK TO SAVEPOINT " + name);
            return client.query("RELEASE SAVEPOINT " + name);
          }
          return client.query(text, values as never);
        },
        release: () => undefined,
      } as unknown as pg.PoolClient;
    },
    end: async () => undefined,
  } as unknown as pg.Pool;
}

async function signBody(body: Buffer): Promise<string> {
  const bodyHash = createHash("sha256").update(body).digest("base64url");
  return new SignJWT({ body: bodyHash })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("Upstash")
    .setSubject(endpointUrl)
    .setIssuedAt()
    .setExpirationTime("2m")
    .sign(new TextEncoder().encode(signingKey));
}

test(
  "signed scheduler sends one reminder and its Telegram button resolves the dose",
  { skip },
  async () => {
    const rawPool = new pg.Pool({ connectionString: databaseUrl, max: 2 });
    const transactionClient = await rawPool.connect();
    await transactionClient.query("BEGIN");
    const pool = createRollbackPool(transactionClient);
    const telegram = new FakeTelegramClient();
    const config: Config = {
      databaseUrl: databaseUrl!,
      jwtSecret: "scheduler-test-jwt-secret-long-enough-for-hs256",
      telegramBotToken: "",
      telegramWebhookSecret: "scheduler-test-webhook-secret",
      telegramBotUsername: "MediAlertTestBot",
      loginRateLimitPerMinute: 10,
      qstashEndpointUrl: endpointUrl,
      qstashCurrentSigningKey: signingKey,
      qstashNextSigningKey: "scheduler-next-signing-key-long-enough-for-hs256",
    };
    const app = await buildApp({
      pool,
      config,
      clock: { now: () => clockNow },
      telegram,
    });
    const chatId = 998877665;
    const body = Buffer.from('{"tick":true}');
    const signature = await signBody(body);

    try {
      const register = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: {
          email: "scheduler_" + Date.now() + "@medialert.test",
          password: "ValidPassword123!@#",
          timezone: "Asia/Kolkata",
          role: "patient",
        },
      });
      assert.equal(register.statusCode, 201, register.body);
      const token = register.json<{ accessToken: string }>().accessToken;
      const authorization = { authorization: "Bearer " + token };
      const profileResponse = await app.inject({
        method: "GET",
        url: "/me",
        headers: authorization,
      });
      const profile = profileResponse.json<{ id: string }>();

      const consent = await app.inject({
        method: "POST",
        url: "/me/consent",
        headers: authorization,
      });
      assert.equal(consent.statusCode, 200, consent.body);
      await transactionClient.query("UPDATE users SET telegram_chat_id = $2 WHERE id = $1", [
        profile.id,
        chatId,
      ]);

      const caregiverRegistration = await app.inject({
        method: "POST",
        url: "/auth/register",
        payload: {
          email: "scheduler_caregiver_" + Date.now() + "@medialert.test",
          password: "ValidPassword123!@#",
          timezone: "Asia/Kolkata",
          role: "caregiver",
        },
      });
      assert.equal(caregiverRegistration.statusCode, 201, caregiverRegistration.body);
      const caregiverToken = caregiverRegistration.json<{ accessToken: string }>().accessToken;
      const caregiverAuthorization = { authorization: "Bearer " + caregiverToken };
      const caregiverProfileResponse = await app.inject({
        method: "GET",
        url: "/me",
        headers: caregiverAuthorization,
      });
      const caregiverProfile = caregiverProfileResponse.json<{ id: string }>();
      const caregiverConsent = await app.inject({
        method: "POST",
        url: "/me/consent",
        headers: caregiverAuthorization,
      });
      assert.equal(caregiverConsent.statusCode, 200, caregiverConsent.body);
      await transactionClient.query("UPDATE users SET telegram_chat_id = $2 WHERE id = $1", [
        caregiverProfile.id,
        chatId - 1,
      ]);
      await transactionClient.query(
        "INSERT INTO caregiver_links (patient_id, caregiver_id, status) VALUES ($1, $2, 'active')",
        [profile.id, caregiverProfile.id],
      );

      const medicineResponse = await app.inject({
        method: "POST",
        url: "/medicines",
        headers: authorization,
        payload: { name: "Scheduler test medicine", dosage: "10mg" },
      });
      assert.equal(medicineResponse.statusCode, 201, medicineResponse.body);
      const medicine = medicineResponse.json<{ id: string }>();

      const date = localDateAt("Asia/Kolkata", clockNow);
      const scheduleResponse = await app.inject({
        method: "POST",
        url: "/medicines/" + medicine.id + "/schedules",
        headers: authorization,
        payload: { timesLocal: ["10:00"], frequency: "daily", startsOn: date },
      });
      assert.equal(scheduleResponse.statusCode, 201, scheduleResponse.body);

      const oldDoseMedicineResponse = await app.inject({
        method: "POST",
        url: "/medicines",
        headers: authorization,
        payload: { name: "Missed streak test medicine", dosage: "5mg" },
      });
      assert.equal(oldDoseMedicineResponse.statusCode, 201, oldDoseMedicineResponse.body);
      const oldDoseMedicine = oldDoseMedicineResponse.json<{ id: string }>();
      const oneDayAgo = localDateAt(
        "Asia/Kolkata",
        new Date(clockNow.getTime() - 24 * 60 * 60 * 1000),
      );
      const twoDaysAgo = localDateAt(
        "Asia/Kolkata",
        new Date(clockNow.getTime() - 48 * 60 * 60 * 1000),
      );
      const oldDoseScheduleResponse = await app.inject({
        method: "POST",
        url: "/medicines/" + oldDoseMedicine.id + "/schedules",
        headers: authorization,
        payload: { timesLocal: ["08:00"], frequency: "daily", startsOn: twoDaysAgo },
      });
      assert.equal(oldDoseScheduleResponse.statusCode, 201, oldDoseScheduleResponse.body);
      const oldDoseSchedule = oldDoseScheduleResponse.json<{ id: string }>();
      await transactionClient.query(
        "INSERT INTO dose_events (schedule_id, scheduled_time, status, resolved_at) " +
          "VALUES ($1, ($2::date + TIME '08:00') AT TIME ZONE 'Asia/Kolkata', 'missed', $4), " +
          "($1, ($3::date + TIME '08:00') AT TIME ZONE 'Asia/Kolkata', 'missed', $4)",
        [oldDoseSchedule.id, twoDaysAgo, oneDayAgo, clockNow],
      );

      const dosesResponse = await app.inject({
        method: "GET",
        url: "/doses/today",
        headers: authorization,
      });
      const doses = dosesResponse.json<{
        doses: { id: string; medicineId: string; medicineName: string; status: string }[];
      }>().doses;
      const dose = doses.find((item) => item.medicineId === medicine.id);
      assert.ok(dose, "today's schedule should generate a dose event");
      assert.equal(dose.status, "scheduled");
      assert.ok(
        doses.some((item) => item.medicineId === oldDoseMedicine.id),
        "the missed-streak schedule should also generate today's dose",
      );

      const invalidBody = Buffer.from('{"tick":false}');
      const unauthorized = await app.inject({
        method: "POST",
        url: "/api/process-reminders",
        headers: { "upstash-signature": signature, "content-type": "application/json" },
        payload: invalidBody.toString("utf8"),
      });
      assert.equal(unauthorized.statusCode, 401);
      assert.equal(telegram.sent.length, 0);

      const request = {
        method: "POST" as const,
        url: "/api/process-reminders",
        headers: { "upstash-signature": signature, "content-type": "application/json" },
        payload: body.toString("utf8"),
      };
      const delivered = await app.inject(request);
      assert.equal(delivered.statusCode, 200, delivered.body);
      const deliveredSummary = delivered.json<{
        remindersSent: number;
        dosesMarkedMissed: number;
        alertsOpened: number;
        alertsNotified: number;
      }>();
      assert.equal(deliveredSummary.remindersSent, 1);
      assert.equal(deliveredSummary.dosesMarkedMissed, 1);
      assert.equal(deliveredSummary.alertsOpened, 1);
      assert.equal(deliveredSummary.alertsNotified, 1);
      assert.equal(telegram.sent.length, 2);
      const reminderMessage = telegram.sent.find((message) =>
        message.text.includes("Scheduler test medicine"),
      );
      const alertMessage = telegram.sent.find((message) =>
        message.text.includes("three consecutive doses"),
      );
      assert.equal(reminderMessage?.chatId, chatId);
      assert.equal(alertMessage?.chatId, chatId - 1);
      assert.deepEqual(reminderMessage?.buttons, [
        { text: "Taken", callback_data: "dose:" + dose.id + ":taken" },
        { text: "Skipped", callback_data: "dose:" + dose.id + ":skipped" },
      ]);

      const replay = await app.inject(request);
      assert.equal(replay.statusCode, 200, replay.body);
      const replaySummary = replay.json<{ remindersSent: number; alertsNotified: number }>();
      assert.equal(replaySummary.remindersSent, 0);
      assert.equal(replaySummary.alertsNotified, 0);
      assert.equal(telegram.sent.length, 2);

      const updateId = 700000000 + (Date.now() % 1000000);
      const callback = await app.inject({
        method: "POST",
        url: "/telegram/webhook",
        headers: { "x-telegram-bot-api-secret-token": config.telegramWebhookSecret },
        payload: {
          update_id: updateId,
          callback_query: {
            id: "scheduler-callback-" + updateId,
            data: "dose:" + dose.id + ":taken",
            message: { chat: { id: chatId } },
          },
        },
      });
      assert.equal(callback.statusCode, 200, callback.body);
      assert.equal(telegram.answered.length, 1);
      assert.match(telegram.answered[0]?.text ?? "", /Marked as taken/);

      const resolved = await app.inject({
        method: "GET",
        url: "/doses/today",
        headers: authorization,
      });
      assert.equal(
        resolved
          .json<{ doses: { id: string; medicineId: string; status: string }[] }>()
          .doses.find((item) => item.medicineId === medicine.id)?.status,
        "taken",
      );
    } finally {
      await app.close();
      await transactionClient.query("ROLLBACK");
      transactionClient.release();
      await rawPool.end();
    }
  },
);
