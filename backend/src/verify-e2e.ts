import assert from "node:assert/strict";
import type pg from "pg";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { systemClock } from "./clock.js";
import { createPool } from "./db.js";
import { localDateAt } from "./doses/events.js";
import { FakeTelegramClient } from "./telegram/client.js";

/** Presents one outer transaction to the API while mapping its transactions to savepoints. */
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
            const name = `e2e_savepoint_${++savepointId}`;
            savepoints.push(name);
            return client.query(`SAVEPOINT ${name}`);
          }
          const name = savepoints.at(-1);
          if (command === "COMMIT" && name) {
            savepoints.pop();
            return client.query(`RELEASE SAVEPOINT ${name}`);
          }
          if (command === "ROLLBACK" && name) {
            savepoints.pop();
            await client.query(`ROLLBACK TO SAVEPOINT ${name}`);
            return client.query(`RELEASE SAVEPOINT ${name}`);
          }
          return client.query(text, values as never);
        },
        release: () => undefined,
      } as unknown as pg.PoolClient;
    },
    end: async () => undefined,
  } as unknown as pg.Pool;
}

async function main() {
  console.log("=== Starting End-to-End Verification against PostgreSQL Database ===");
  const config = loadConfig();
  const rawPool = createPool(config.databaseUrl);
  const transactionClient = await rawPool.connect();
  await transactionClient.query("BEGIN");
  const pool = createRollbackPool(transactionClient);
  const telegram = new FakeTelegramClient();
  const app = await buildApp({ pool, config, clock: systemClock, telegram });

  const timestamp = Date.now();
  const patientEmail = `patient_e2e_${timestamp}@medialert.test`;
  const caregiverEmail = `caregiver_e2e_${timestamp}@medialert.test`;
  const password = "ValidPassword123!@#";

  const createdUserIds: string[] = [];
  const updateId = timestamp * 10;

  try {
    // -------------------------------------------------------------
    // Step 1: Patient Registration
    // -------------------------------------------------------------
    console.log(`\n[1/7] Registering patient: ${patientEmail}...`);
    const regRes = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: patientEmail, password, timezone: "Asia/Kolkata", role: "patient" },
    });
    assert.equal(regRes.statusCode, 201, `Registration failed: ${regRes.body}`);
    const { accessToken: patientToken } = regRes.json();
    assert.ok(patientToken, "Access token must be returned");

    // Retrieve patient profile and id
    const profileRes = await app.inject({
      method: "GET",
      url: "/me",
      headers: { authorization: `Bearer ${patientToken}` },
    });
    assert.equal(profileRes.statusCode, 200);
    const patientProfile = profileRes.json();
    createdUserIds.push(patientProfile.id);
    console.log(`  ✓ Patient registered with id: ${patientProfile.id}`);
    assert.equal(patientProfile.telegramLinked, false);

    // -------------------------------------------------------------
    // Step 2: Patient Consent
    // -------------------------------------------------------------
    console.log("\n[2/7] Recording patient medical notice consent...");
    const consentRes = await app.inject({
      method: "POST",
      url: "/me/consent",
      headers: { authorization: `Bearer ${patientToken}` },
    });
    assert.equal(consentRes.statusCode, 200);
    const postConsentProfile = await app.inject({
      method: "GET",
      url: "/me",
      headers: { authorization: `Bearer ${patientToken}` },
    });
    assert.equal(postConsentProfile.json().consentGiven, true);
    console.log("  ✓ Patient consent recorded in PostgreSQL database");

    // -------------------------------------------------------------
    // Step 3: Telegram Linking
    // -------------------------------------------------------------
    console.log("\n[3/7] Generating Telegram link code and linking via Telegram webhook...");
    const linkCodeRes = await app.inject({
      method: "POST",
      url: "/telegram/link-codes",
      headers: { authorization: `Bearer ${patientToken}` },
    });
    assert.equal(linkCodeRes.statusCode, 201);
    const { code: tgCode } = linkCodeRes.json();
    console.log(`  ✓ One-time Telegram link code: ${tgCode}`);

    const patientChatId = 987650000 + (timestamp % 10000);
    const webhookRes = await app.inject({
      method: "POST",
      url: "/telegram/webhook",
      headers: { "x-telegram-bot-api-secret-token": config.telegramWebhookSecret },
      payload: {
        update_id: updateId + 1,
        message: {
          chat: { id: patientChatId },
          text: `/start ${tgCode}`,
        },
      },
    });
    assert.equal(webhookRes.statusCode, 200, `Webhook failed: ${webhookRes.body}`);

    // Verify patient profile now shows telegramLinked
    const linkedProfileRes = await app.inject({
      method: "GET",
      url: "/me",
      headers: { authorization: `Bearer ${patientToken}` },
    });
    assert.equal(linkedProfileRes.json().telegramLinked, true);
    console.log(`  ✓ Telegram account linked with chat_id: ${patientChatId}`);

    // -------------------------------------------------------------
    // Step 4: Adding Medicine and Schedule
    // -------------------------------------------------------------
    console.log("\n[4/7] Adding medicine and setting dose schedule...");
    const medRes = await app.inject({
      method: "POST",
      url: "/medicines",
      headers: { authorization: `Bearer ${patientToken}` },
      payload: {
        name: "Metformin",
        dosage: "500mg",
        notes: "Take 1 tablet after meals",
      },
    });
    assert.equal(medRes.statusCode, 201);
    const medicine = medRes.json();
    console.log(`  ✓ Medicine created: ${medicine.name} (id: ${medicine.id})`);

    const todayStr = localDateAt("Asia/Kolkata", systemClock.now());
    const schedRes = await app.inject({
      method: "POST",
      url: `/medicines/${medicine.id}/schedules`,
      headers: { authorization: `Bearer ${patientToken}` },
      payload: {
        timesLocal: ["08:00", "13:00", "20:00"],
        frequency: "daily",
        startsOn: todayStr,
      },
    });
    assert.equal(schedRes.statusCode, 201);
    const schedule = schedRes.json();
    console.log(`  ✓ Schedule created with times: ${schedule.timesLocal.join(", ")}`);

    // -------------------------------------------------------------
    // Step 5: Recording a Dose ("I Took This")
    // -------------------------------------------------------------
    console.log("\n[5/7] Fetching today's doses and resolving 'I Took This'...");
    const dosesRes = await app.inject({
      method: "GET",
      url: "/doses/today",
      headers: { authorization: `Bearer ${patientToken}` },
    });
    assert.equal(dosesRes.statusCode, 200);
    const { doses } = dosesRes.json();
    assert.ok(doses.length > 0, "Dose events must be generated for today");
    console.log(`  ✓ Today's generated doses: ${doses.length} dose event(s)`);

    const targetDose = doses[0];
    assert.equal(targetDose.status, "scheduled");

    const resolveRes = await app.inject({
      method: "POST",
      url: `/doses/${targetDose.id}/resolve`,
      headers: { authorization: `Bearer ${patientToken}` },
      payload: { status: "taken" },
    });
    assert.equal(resolveRes.statusCode, 200);
    assert.equal(resolveRes.json().status, "taken");

    // Direct database verification in PostgreSQL
    const dbDoseCheck = await pool.query(
      `SELECT status, resolved_at FROM dose_events WHERE id = $1`,
      [targetDose.id],
    );
    assert.equal(dbDoseCheck.rows[0].status, "taken");
    assert.ok(dbDoseCheck.rows[0].resolved_at !== null, "resolved_at must be populated");
    console.log(`  ✓ Dose ${targetDose.id} verified as 'taken' in PostgreSQL dose_events`);

    // -------------------------------------------------------------
    // Step 6: Caregiver Invite and Approval Flow
    // -------------------------------------------------------------
    console.log("\n[6/7] Testing Caregiver Invite, Request, and Patient Approval...");
    // Register caregiver
    const cgRegRes = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: { email: caregiverEmail, password, timezone: "Asia/Kolkata", role: "caregiver" },
    });
    assert.equal(cgRegRes.statusCode, 201);
    const { accessToken: caregiverToken } = cgRegRes.json();

    const cgProfileRes = await app.inject({
      method: "GET",
      url: "/me",
      headers: { authorization: `Bearer ${caregiverToken}` },
    });
    const caregiverProfile = cgProfileRes.json();
    createdUserIds.push(caregiverProfile.id);

    // Link caregiver's telegram
    const cgTgCodeRes = await app.inject({
      method: "POST",
      url: "/telegram/link-codes",
      headers: { authorization: `Bearer ${caregiverToken}` },
    });
    const cgTgCode = cgTgCodeRes.json().code;
    const cgChatId = 887760000 + (timestamp % 10000);
    await app.inject({
      method: "POST",
      url: "/telegram/webhook",
      headers: { "x-telegram-bot-api-secret-token": config.telegramWebhookSecret },
      payload: {
        update_id: updateId + 2,
        message: { chat: { id: cgChatId }, text: `/start ${cgTgCode}` },
      },
    });

    // Patient generates caregiver invite code
    const inviteRes = await app.inject({
      method: "POST",
      url: "/caregiver-invites",
      headers: { authorization: `Bearer ${patientToken}` },
    });
    assert.equal(inviteRes.statusCode, 201);
    const { code: inviteCode } = inviteRes.json();
    console.log(`  ✓ Caregiver invite code generated: ${inviteCode}`);

    // Caregiver redeems invite code via Telegram
    const cgRedeemRes = await app.inject({
      method: "POST",
      url: "/telegram/webhook",
      headers: { "x-telegram-bot-api-secret-token": config.telegramWebhookSecret },
      payload: {
        update_id: updateId + 3,
        message: { chat: { id: cgChatId }, text: `/start ${inviteCode}` },
      },
    });
    assert.equal(cgRedeemRes.statusCode, 200);

    // Patient checks caregiver links list
    const patientLinksRes = await app.inject({
      method: "GET",
      url: "/caregiver-links",
      headers: { authorization: `Bearer ${patientToken}` },
    });
    assert.equal(patientLinksRes.statusCode, 200);
    const { links } = patientLinksRes.json();
    assert.ok(links.length > 0, "Patient must see the pending caregiver link");
    const pendingLink = links.find(
      (l: { caregiverId: string; id: string; status: string }) =>
        l.caregiverId === caregiverProfile.id,
    );
    assert.ok(pendingLink, "Link for caregiver must be present");
    assert.equal(pendingLink.status, "pending");
    console.log(`  ✓ Found pending caregiver link (id: ${pendingLink.id})`);

    // Patient approves caregiver link
    const approveRes = await app.inject({
      method: "POST",
      url: `/caregiver-links/${pendingLink.id}/approve`,
      headers: { authorization: `Bearer ${patientToken}` },
    });
    assert.equal(approveRes.statusCode, 200);
    assert.equal(approveRes.json().status, "active");

    // Direct verification in PostgreSQL
    const dbLinkCheck = await pool.query(`SELECT status FROM caregiver_links WHERE id = $1`, [
      pendingLink.id,
    ]);
    assert.equal(dbLinkCheck.rows[0].status, "active");
    console.log(`  ✓ Caregiver link status confirmed 'active' in PostgreSQL database`);

    // -------------------------------------------------------------
    // Step 7: Audit Log Verification
    // -------------------------------------------------------------
    console.log("\n[7/7] Verifying append-only audit trail in PostgreSQL...");
    const auditRes = await pool.query(
      `SELECT action, target_table, source FROM audit_logs
       WHERE actor_user_id = ANY($1::uuid[])
       ORDER BY created_at`,
      [createdUserIds],
    );
    const actions = auditRes.rows.map((r) => r.action);
    console.log("  Audit entries recorded:", actions.join(" -> "));
    assert.ok(actions.includes("user_registered"), "user_registered audit entry required");
    assert.ok(actions.includes("telegram_linked"), "telegram_linked audit entry required");
    assert.ok(actions.includes("medicine_created"), "medicine_created audit entry required");
    assert.ok(actions.includes("schedule_created"), "schedule_created audit entry required");
    assert.ok(actions.includes("dose_resolved"), "dose_resolved audit entry required");
    assert.ok(
      actions.includes("caregiver_link_approved"),
      "caregiver_link_approved audit entry required",
    );
    console.log("  ✓ All required audit events verified in PostgreSQL audit_logs");

    console.log("\n============================================================");
    console.log("🎉 ALL E2E VERIFICATION CHECKS PASSED AGAINST POSTGRESQL DATABASE!");
    console.log("============================================================\n");
  } finally {
    await app.close();
    await transactionClient.query("ROLLBACK");
    transactionClient.release();
    try {
      const testEmails = [patientEmail, caregiverEmail];
      const testUpdateIds = [updateId + 1, updateId + 2, updateId + 3];
      const users = await rawPool.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM users WHERE email = ANY($1::text[])",
        [testEmails],
      );
      const updates = await rawPool.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM inbound_messages WHERE telegram_update_id = ANY($1::bigint[])",
        [testUpdateIds],
      );
      assert.equal(users.rows[0]?.count, 0, "E2E test accounts must not remain in PostgreSQL");
      assert.equal(updates.rows[0]?.count, 0, "E2E webhook updates must not remain in PostgreSQL");
      console.log(
        "E2E transaction rolled back and PostgreSQL contains no test accounts or webhook rows.",
      );
    } finally {
      await rawPool.end();
    }
  }
}

main().catch((err) => {
  console.error("\n❌ E2E Verification failed:", err);
  process.exit(1);
});
