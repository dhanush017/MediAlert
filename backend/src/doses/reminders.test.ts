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
function createRollbackPool(client: pg.PoolClient, rawPool: pg.Pool): pg.Pool {
  let savepointId = 0;
  return {
    query: (text: string, values?: unknown[]) => client.query(text, values as never),
    connect: async () => {
      const savepoints: string[] = [];
      let schedulerClient: pg.PoolClient | undefined;
      return {
        query: async (text: string, values?: unknown[]) => {
          const command = text.trim().toUpperCase();
          if (command.startsWith("SELECT PG_TRY_ADVISORY_LOCK")) {
            schedulerClient = await rawPool.connect();
            return schedulerClient.query(text, values as never);
          }
          if (schedulerClient) return schedulerClient.query(text, values as never);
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
        release: () => schedulerClient?.release(),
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
    const rawPool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
    const transactionClient = await rawPool.connect();
    await transactionClient.query("BEGIN");
    const pool = createRollbackPool(transactionClient, rawPool);
    const telegram = new FakeTelegramClient();
    const config: Config = {
      databaseUrl: databaseUrl!,
      jwtSecret: "scheduler-test-jwt-secret-long-enough-for-hs256",
      telegramBotToken: "",
      telegramWebhookSecret: "scheduler-test-webhook-secret",
      telegramBotUsername: "MediAlertTestBot",
      loginRateLimitPerMinute: 10,
      prescriptionScanRateLimitPerMinute: 5,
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
      for (const frequency of ["weekly", "as_needed"]) {
        const unsupportedSchedule = await app.inject({
          method: "POST",
          url: "/medicines/" + medicine.id + "/schedules",
          headers: authorization,
          payload: { timesLocal: ["10:00"], frequency, startsOn: date },
        });
        assert.equal(unsupportedSchedule.statusCode, 400, `${frequency} must remain unsupported`);
      }

      const editableMedicineResponse = await app.inject({
        method: "POST",
        url: "/medicines",
        headers: authorization,
        payload: { name: "Schedule edit test medicine" },
      });
      assert.equal(editableMedicineResponse.statusCode, 201, editableMedicineResponse.body);
      const editableMedicine = editableMedicineResponse.json<{ id: string }>();
      const editableScheduleResponse = await app.inject({
        method: "POST",
        url: "/medicines/" + editableMedicine.id + "/schedules",
        headers: authorization,
        payload: { timesLocal: ["09:00", "10:00", "20:00"], frequency: "daily", startsOn: date },
      });
      assert.equal(editableScheduleResponse.statusCode, 201, editableScheduleResponse.body);
      const editableSchedule = editableScheduleResponse.json<{ id: string }>();
      const initialToday = await app.inject({
        method: "GET",
        url: "/doses/today",
        headers: authorization,
      });
      const editableDoses = initialToday
        .json<{ doses: { id: string; medicineId: string; scheduledAt: string }[] }>()
        .doses.filter((item) => item.medicineId === editableMedicine.id);
      assert.equal(editableDoses.length, 3);
      const resolvedDose = editableDoses.find((item) => item.scheduledAt.includes("04:30:00.000Z"));
      assert.ok(resolvedDose, "the 10:00 local dose should be present");
      const resolvedResponse = await app.inject({
        method: "POST",
        url: "/doses/" + resolvedDose.id + "/resolve",
        headers: authorization,
        payload: { status: "taken" },
      });
      assert.equal(resolvedResponse.statusCode, 200, resolvedResponse.body);
      const skippedDose = editableDoses.find((item) => item.scheduledAt.includes("14:30:00.000Z"));
      assert.ok(skippedDose, "the 20:00 local dose should be present");
      const skippedResponse = await app.inject({
        method: "POST",
        url: "/doses/" + skippedDose.id + "/resolve",
        headers: authorization,
        payload: { status: "skipped" },
      });
      assert.equal(skippedResponse.statusCode, 200, skippedResponse.body);
      const missedDose = editableDoses.find((item) => item.scheduledAt.includes("03:30:00.000Z"));
      assert.ok(missedDose, "the 09:00 local dose should be present");
      await transactionClient.query(
        `UPDATE dose_events SET status = 'missed', reminded_at = $2, resolved_at = $2
          WHERE id = $1`,
        [missedDose.id, clockNow],
      );

      const scheduleUpdate = await app.inject({
        method: "PUT",
        url: "/medicines/" + editableMedicine.id + "/schedules/" + editableSchedule.id,
        headers: authorization,
        payload: { timesLocal: ["21:00"], frequency: "daily", startsOn: date },
      });
      assert.equal(scheduleUpdate.statusCode, 200, scheduleUpdate.body);
      const afterEdit = await app.inject({
        method: "GET",
        url: "/doses/today",
        headers: authorization,
      });
      const afterEditDoses = afterEdit
        .json<{ doses: { id: string; medicineId: string; status: string }[] }>()
        .doses.filter((item) => item.medicineId === editableMedicine.id);
      assert.deepEqual(afterEditDoses.map((item) => item.status).sort(), [
        "missed",
        "scheduled",
        "skipped",
        "taken",
      ]);

      const deleteResponse = await app.inject({
        method: "DELETE",
        url: "/medicines/" + editableMedicine.id,
        headers: authorization,
      });
      assert.equal(deleteResponse.statusCode, 204, deleteResponse.body);
      const editHistory = await transactionClient.query<{ status: string; count: string }>(
        `SELECT d.status, count(*)::text AS count
           FROM dose_events d JOIN schedules s ON s.id = d.schedule_id
          WHERE s.medicine_id = $1 GROUP BY d.status`,
        [editableMedicine.id],
      );
      assert.deepEqual(
        Object.fromEntries(editHistory.rows.map((row) => [row.status, Number(row.count)])),
        { cancelled: 1, missed: 1, skipped: 1, taken: 1 },
      );

      const oldDoseMedicineResponse = await app.inject({
        method: "POST",
        url: "/medicines",
        headers: authorization,
        payload: { name: "Missed streak test medicine", dosage: "5mg" },
      });
      assert.equal(oldDoseMedicineResponse.statusCode, 201, oldDoseMedicineResponse.body);
      const oldDoseMedicine = oldDoseMedicineResponse.json<{ id: string }>();
      const sixDaysAgo = localDateAt(
        "Asia/Kolkata",
        new Date(clockNow.getTime() - 6 * 24 * 60 * 60 * 1000),
      );
      const oneDayAgo = localDateAt(
        "Asia/Kolkata",
        new Date(clockNow.getTime() - 24 * 60 * 60 * 1000),
      );
      const twoDaysAgo = localDateAt(
        "Asia/Kolkata",
        new Date(clockNow.getTime() - 48 * 60 * 60 * 1000),
      );
      const threeDaysAgo = localDateAt(
        "Asia/Kolkata",
        new Date(clockNow.getTime() - 72 * 60 * 60 * 1000),
      );
      const oldDoseScheduleResponse = await app.inject({
        method: "POST",
        url: "/medicines/" + oldDoseMedicine.id + "/schedules",
        headers: authorization,
        payload: { timesLocal: ["08:00"], frequency: "daily", startsOn: sixDaysAgo },
      });
      assert.equal(oldDoseScheduleResponse.statusCode, 201, oldDoseScheduleResponse.body);
      const oldDoseSchedule = oldDoseScheduleResponse.json<{ id: string }>();
      await transactionClient.query(
        "INSERT INTO dose_events (schedule_id, scheduled_time, status, reminded_at, resolved_at) " +
          "VALUES ($1, ($2::date + TIME '08:00') AT TIME ZONE 'Asia/Kolkata', 'missed', " +
          "($2::date + TIME '08:00') AT TIME ZONE 'Asia/Kolkata', $4), " +
          "($1, ($3::date + TIME '08:00') AT TIME ZONE 'Asia/Kolkata', 'missed', " +
          "($3::date + TIME '08:00') AT TIME ZONE 'Asia/Kolkata', $4)",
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
      await transactionClient.query(
        `UPDATE dose_events
            SET status = 'missed', reminded_at = $2, resolved_at = $2
          WHERE schedule_id = $1
            AND (scheduled_time AT TIME ZONE 'Asia/Kolkata')::date = $3::date`,
        [oldDoseSchedule.id, clockNow, date],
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
        overdueDosesRemaining: number;
      }>();
      assert.equal(deliveredSummary.remindersSent, 1);
      assert.equal(deliveredSummary.dosesMarkedMissed, 4);
      assert.equal(deliveredSummary.alertsOpened, 1);
      assert.equal(deliveredSummary.alertsNotified, 1);
      assert.equal(deliveredSummary.overdueDosesRemaining, 0);
      const backfillCount = await transactionClient.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM dose_events
          WHERE schedule_id = $1
            AND (scheduled_time AT TIME ZONE 'Asia/Kolkata')::date
              BETWEEN $2::date AND $3::date`,
        [oldDoseSchedule.id, sixDaysAgo, date],
      );
      assert.equal(Number(backfillCount.rows[0]?.count), 7);
      const schedulerHealth = await app.inject({ method: "GET", url: "/health/scheduler" });
      assert.equal(schedulerHealth.statusCode, 200, schedulerHealth.body);
      assert.equal(schedulerHealth.json<{ status: string }>().status, "ok");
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

      await transactionClient.query(
        `INSERT INTO medicines (patient_id, name)
         SELECT $1, 'Backfill burst fixture ' || series::text
           FROM generate_series(1, 73) AS series`,
        [profile.id],
      );
      await transactionClient.query(
        `INSERT INTO schedules (medicine_id, times_local, frequency, starts_on, ends_on)
         SELECT id, ARRAY['00:00','01:00','02:00','03:00','04:00','05:00','06:00','07:00'],
                'daily', $2::date - 6, $2::date
           FROM medicines
          WHERE patient_id = $1 AND name LIKE 'Backfill burst fixture %'`,
        [profile.id, date],
      );
      const neverSentMedicine = await transactionClient.query<{ id: string }>(
        `INSERT INTO medicines (patient_id, name)
         VALUES ($1, 'Never-sent alert fixture') RETURNING id`,
        [profile.id],
      );
      const neverSentSchedule = await transactionClient.query<{ id: string }>(
        `INSERT INTO schedules (medicine_id, times_local, frequency, starts_on, ends_on)
         VALUES ($1, ARRAY['08:00'], 'daily', $2::date, $3::date)
         RETURNING id`,
        [neverSentMedicine.rows[0]!.id, threeDaysAgo, oneDayAgo],
      );
      await transactionClient.query(
        `INSERT INTO dose_events (schedule_id, scheduled_time, status, resolved_at)
         VALUES ($1, ($2::date + TIME '08:00') AT TIME ZONE 'Asia/Kolkata', 'missed', $5),
                ($1, ($3::date + TIME '08:00') AT TIME ZONE 'Asia/Kolkata', 'missed', $5),
                ($1, ($4::date + TIME '08:00') AT TIME ZONE 'Asia/Kolkata', 'missed', $5)`,
        [neverSentSchedule.rows[0]!.id, threeDaysAgo, twoDaysAgo, oneDayAgo, clockNow],
      );
      const backfillRun = await app.inject(request);
      assert.equal(backfillRun.statusCode, 200, backfillRun.body);
      const backfillSummary = backfillRun.json<{
        remindersSent: number;
        dosesMarkedMissed: number;
        alertsOpened: number;
        alertsNotified: number;
        overdueDosesRemaining: number;
      }>();
      assert.equal(backfillSummary.remindersSent, 0);
      assert.equal(backfillSummary.dosesMarkedMissed, 500);
      assert.equal(backfillSummary.alertsOpened, 0);
      assert.equal(backfillSummary.alertsNotified, 0);
      assert.ok(backfillSummary.overdueDosesRemaining > 0);
      assert.equal(
        telegram.sent.length,
        2,
        "backfilled overdue doses must not be sent as reminders",
      );
      const neverSentAlerts = await transactionClient.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM alerts WHERE medicine_id = $1",
        [neverSentMedicine.rows[0]!.id],
      );
      assert.equal(Number(neverSentAlerts.rows[0]?.count), 0);

      const concurrentMedicineResponse = await app.inject({
        method: "POST",
        url: "/medicines",
        headers: authorization,
        payload: { name: "Concurrent reminder fixture" },
      });
      assert.equal(concurrentMedicineResponse.statusCode, 201, concurrentMedicineResponse.body);
      const concurrentMedicine = concurrentMedicineResponse.json<{ id: string }>();
      const concurrentScheduleResponse = await app.inject({
        method: "POST",
        url: "/medicines/" + concurrentMedicine.id + "/schedules",
        headers: authorization,
        payload: { timesLocal: ["10:30"], frequency: "daily", startsOn: date },
      });
      assert.equal(concurrentScheduleResponse.statusCode, 201, concurrentScheduleResponse.body);

      let markSendStarted!: () => void;
      const sendStarted = new Promise<void>((resolve) => {
        markSendStarted = resolve;
      });
      let releaseSend!: () => void;
      const sendGate = new Promise<void>((resolve) => {
        releaseSend = resolve;
      });
      const originalSend = telegram.sendMessage.bind(telegram);
      telegram.sendMessage = async (target, text, buttons) => {
        if (text.includes("Concurrent reminder fixture")) {
          markSendStarted();
          await sendGate;
        }
        await originalSend(target, text, buttons);
      };
      const firstConcurrentRun = app.inject(request);
      try {
        await sendStarted;
        const competingRun = await app.inject(request);
        assert.equal(competingRun.statusCode, 503);
        assert.deepEqual(competingRun.json(), { error: "scheduler_already_running" });
        releaseSend();
        const firstResponse = await firstConcurrentRun;
        assert.equal(firstResponse.statusCode, 200, firstResponse.body);
        assert.equal(firstResponse.json<{ remindersSent: number }>().remindersSent, 1);
        assert.equal(
          telegram.sent.filter((message) => message.text.includes("Concurrent reminder fixture"))
            .length,
          1,
        );
      } finally {
        releaseSend();
        telegram.sendMessage = originalSend;
      }

      const failureMedicineResponse = await app.inject({
        method: "POST",
        url: "/medicines",
        headers: authorization,
        payload: { name: "Scheduler recovery test medicine" },
      });
      assert.equal(failureMedicineResponse.statusCode, 201, failureMedicineResponse.body);
      const failureMedicine = failureMedicineResponse.json<{ id: string }>();
      const failureScheduleResponse = await app.inject({
        method: "POST",
        url: "/medicines/" + failureMedicine.id + "/schedules",
        headers: authorization,
        payload: { timesLocal: ["10:30"], frequency: "daily", startsOn: date },
      });
      assert.equal(failureScheduleResponse.statusCode, 201, failureScheduleResponse.body);
      const successfulSend = telegram.sendMessage.bind(telegram);
      telegram.sendMessage = async () => {
        throw new Error("simulated provider outage");
      };
      const failedRun = await app.inject(request);
      assert.equal(failedRun.statusCode, 503, failedRun.body);
      assert.equal(failedRun.json<{ failureCode: string }>().failureCode, "reminder_delivery");
      const degradedHealth = await app.inject({ method: "GET", url: "/health/scheduler" });
      assert.equal(degradedHealth.statusCode, 503);
      assert.equal(degradedHealth.json<{ status: string }>().status, "degraded");

      telegram.sendMessage = successfulSend;
      const recoveredRun = await app.inject(request);
      assert.equal(recoveredRun.statusCode, 200, recoveredRun.body);
      const recoveredHealth = await app.inject({ method: "GET", url: "/health/scheduler" });
      assert.equal(recoveredHealth.statusCode, 200);
      assert.equal(recoveredHealth.json<{ status: string }>().status, "ok");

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

      for (let attempt = 0; attempt < 5; attempt += 1) {
        const scanResponse = await app.inject({
          method: "POST",
          url: "/prescriptions/scan",
          headers: authorization,
        });
        assert.equal(scanResponse.statusCode, 503);
        assert.equal(scanResponse.json<{ error: string }>().error, "scan_not_configured");
      }
      const rateLimitedScan = await app.inject({
        method: "POST",
        url: "/prescriptions/scan",
        headers: authorization,
      });
      assert.equal(rateLimitedScan.statusCode, 429);
    } finally {
      await app.close();
      await transactionClient.query("ROLLBACK");
      transactionClient.release();
      await rawPool.end();
    }
  },
);
