import type pg from "pg";
import type { Clock } from "../clock.js";
import type { Db } from "../db.js";
import { writeAudit } from "../audit.js";
import { withTransaction } from "../db.js";
import { hashToken } from "../auth/tokens.js";
import type { TelegramClient } from "./client.js";
import { CONSENT_CALLBACK, CONSENT_TEXT, CONSENT_TYPE, CONSENT_VERSION } from "./consent.js";

export interface TelegramUpdate {
  update_id: number;
  message?: { chat: { id: number }; text?: string };
  callback_query?: { id: string; data?: string; message?: { chat: { id: number } } };
}

export interface HandlerDeps {
  pool: pg.Pool;
  telegram: TelegramClient;
  clock: Clock;
}

type CodePurpose = "telegram_link" | "caregiver_invite";

const INVALID_CODE = "That link code is invalid or has expired. Create a new one in the app.";
const CONSENT_BUTTON = [{ text: "I agree", callback_data: CONSENT_CALLBACK }];
const DOSE_CALLBACK = /^dose:([0-9a-f-]{36}):(taken|skipped)$/i;

async function findUserIdByChat(db: Db, chatId: number): Promise<string | null> {
  const res = await db.query<{ id: string }>(
    `SELECT id FROM users WHERE telegram_chat_id = $1 AND deleted_at IS NULL`,
    [chatId],
  );
  return res.rows[0]?.id ?? null;
}

export async function hasCurrentConsent(db: Db, userId: string): Promise<boolean> {
  const res = await db.query(
    `SELECT 1 FROM consents WHERE user_id = $1 AND consent_type = $2 AND version = $3 LIMIT 1`,
    [userId, CONSENT_TYPE, CONSENT_VERSION],
  );
  return (res.rowCount ?? 0) > 0;
}

/**
 * Locks an unused, unexpired code of the given purpose and marks it used. Returns the code's
 * owner, or null if the code is invalid, expired, or already used. Must run inside a transaction.
 */
async function redeemCode(
  client: pg.PoolClient,
  code: string,
  purpose: CodePurpose,
  now: Date,
): Promise<{ userId: string } | null> {
  const found = await client.query<{ id: string; user_id: string }>(
    `SELECT id, user_id FROM link_codes
      WHERE code_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > $3
      FOR UPDATE`,
    [hashToken(code), purpose, now],
  );
  const row = found.rows[0];
  if (!row) return null;
  await client.query(`UPDATE link_codes SET used_at = $2 WHERE id = $1`, [row.id, now]);
  return { userId: row.user_id };
}

async function linkChat(deps: HandlerDeps, chatId: number, code: string): Promise<string> {
  const now = deps.clock.now();
  return withTransaction(deps.pool, async (client) => {
    const codeOwner = await client.query<{ user_id: string }>(
      `SELECT user_id FROM link_codes
        WHERE code_hash = $1 AND purpose = 'telegram_link' AND used_at IS NULL AND expires_at > $2
        FOR UPDATE`,
      [hashToken(code), now],
    );
    const ownerId = codeOwner.rows[0]?.user_id;
    if (!ownerId) return INVALID_CODE;

    // Checked before the code is consumed, so a rejected link leaves the code usable.
    const chatUser = await findUserIdByChat(client, chatId);
    if (chatUser && chatUser !== ownerId) {
      return "This Telegram chat is already linked to a different MediAlert account.";
    }

    const ownerChat = await client.query<{ telegram_chat_id: string | null }>(
      `SELECT telegram_chat_id FROM users WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
      [ownerId],
    );
    const current = ownerChat.rows[0]?.telegram_chat_id;
    if (current && Number(current) !== chatId) {
      return "This MediAlert account is already linked to a different Telegram chat.";
    }

    await redeemCode(client, code, "telegram_link", now);
    await client.query(`UPDATE users SET telegram_chat_id = $2 WHERE id = $1`, [ownerId, chatId]);
    await writeAudit(client, {
      actorUserId: ownerId,
      action: "telegram_linked",
      targetTable: "users",
      targetId: ownerId,
      source: "telegram",
    });
    return "Your Telegram chat is now linked to MediAlert.";
  });
}

async function requestCaregiverLink(
  deps: HandlerDeps,
  chatId: number,
  code: string,
): Promise<{ reply: string; patientChat?: number }> {
  const caregiverId = await findUserIdByChat(deps.pool, chatId);
  if (!caregiverId) {
    return {
      reply: "Link your MediAlert account first. Create a link code in the app, then open it here.",
    };
  }

  const now = deps.clock.now();
  return withTransaction(deps.pool, async (client) => {
    const invite = await client.query<{ user_id: string }>(
      `SELECT user_id FROM link_codes
        WHERE code_hash = $1 AND purpose = 'caregiver_invite' AND used_at IS NULL AND expires_at > $2
        FOR UPDATE`,
      [hashToken(code), now],
    );
    const patientId = invite.rows[0]?.user_id;
    if (!patientId) return { reply: INVALID_CODE };
    if (patientId === caregiverId) return { reply: "You cannot be your own caregiver." };

    const existing = await client.query(
      `SELECT 1 FROM caregiver_links
        WHERE patient_id = $1 AND caregiver_id = $2 AND status <> 'revoked'`,
      [patientId, caregiverId],
    );
    if ((existing.rowCount ?? 0) > 0) {
      return { reply: "You are already linked with this patient." };
    }

    const link = await client.query<{ id: string }>(
      `INSERT INTO caregiver_links (patient_id, caregiver_id, status)
       VALUES ($1, $2, 'pending') RETURNING id`,
      [patientId, caregiverId],
    );
    await redeemCode(client, code, "caregiver_invite", now);
    await writeAudit(client, {
      actorUserId: caregiverId,
      action: "caregiver_link_requested",
      targetTable: "caregiver_links",
      targetId: link.rows[0]!.id,
      newState: { status: "pending" },
      source: "telegram",
    });

    const patientChat = await client.query<{ telegram_chat_id: string | null }>(
      `SELECT telegram_chat_id FROM users WHERE id = $1`,
      [patientId],
    );
    const chat = patientChat.rows[0]?.telegram_chat_id;
    return {
      reply: "Request sent. The patient will approve it in the MediAlert app.",
      patientChat: chat ? Number(chat) : undefined,
    };
  });
}

async function promptConsentIfNeeded(
  deps: HandlerDeps,
  chatId: number,
  userId: string,
  lead: string,
): Promise<void> {
  if (await hasCurrentConsent(deps.pool, userId)) {
    await deps.telegram.sendMessage(chatId, lead);
    return;
  }
  await deps.telegram.sendMessage(chatId, `${lead}\n\n${CONSENT_TEXT}`, CONSENT_BUTTON);
}

async function handleStart(
  deps: HandlerDeps,
  chatId: number,
  param: string | undefined,
): Promise<void> {
  const { telegram } = deps;

  if (!param) {
    const userId = await findUserIdByChat(deps.pool, chatId);
    if (!userId) {
      await telegram.sendMessage(
        chatId,
        "Welcome to MediAlert Reminders. To link your account, create a link code in the MediAlert app and send it here.",
      );
      return;
    }
    await promptConsentIfNeeded(deps, chatId, userId, "Your chat is linked to MediAlert.");
    return;
  }

  const lookup = await deps.pool.query<{ purpose: CodePurpose }>(
    `SELECT purpose FROM link_codes
      WHERE code_hash = $1 AND used_at IS NULL AND expires_at > $2`,
    [hashToken(param), deps.clock.now()],
  );
  const purpose = lookup.rows[0]?.purpose;

  if (purpose === "caregiver_invite") {
    const result = await requestCaregiverLink(deps, chatId, param);
    await telegram.sendMessage(chatId, result.reply);
    if (result.patientChat !== undefined) {
      await telegram.sendMessage(
        result.patientChat,
        "A caregiver has asked to follow your medicine schedule. Approve or decline it in the MediAlert app.",
      );
    }
    return;
  }

  if (purpose === "telegram_link") {
    const reply = await linkChat(deps, chatId, param);
    const userId = await findUserIdByChat(deps.pool, chatId);
    if (userId) {
      await promptConsentIfNeeded(deps, chatId, userId, reply);
    } else {
      await telegram.sendMessage(chatId, reply);
    }
    return;
  }

  await telegram.sendMessage(chatId, INVALID_CODE);
}

async function handleConsentTap(
  deps: HandlerDeps,
  callbackId: string,
  chatId: number,
): Promise<void> {
  const userId = await findUserIdByChat(deps.pool, chatId);
  if (!userId) {
    await deps.telegram.answerCallbackQuery(callbackId, "Link your account first.");
    return;
  }

  await withTransaction(deps.pool, async (client) => {
    if (await hasCurrentConsent(client, userId)) return;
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
      source: "telegram",
    });
  });

  await deps.telegram.answerCallbackQuery(callbackId, "Thank you.");
  await deps.telegram.sendMessage(
    chatId,
    "Thank you. You can now add your medicines in the MediAlert app.",
  );
}

async function handleDoseTap(
  deps: HandlerDeps,
  callbackId: string,
  chatId: number,
  doseId: string,
  status: "taken" | "skipped",
): Promise<void> {
  const result = await withTransaction(deps.pool, async (client) => {
    const userId = await findUserIdByChat(client, chatId);
    if (!userId) return "Link your Telegram chat to a MediAlert account first.";
    if (!(await hasCurrentConsent(client, userId)))
      return "Please accept the consent message first.";

    const found = await client.query<{ status: string }>(
      `SELECT d.status
         FROM dose_events d
         JOIN schedules s ON s.id = d.schedule_id
         JOIN medicines m ON m.id = s.medicine_id
         JOIN users u ON u.id = m.patient_id
        WHERE d.id = $1 AND u.id = $2 AND u.telegram_chat_id = $3
          AND s.frequency = 'daily'
          AND u.deleted_at IS NULL AND m.deleted_at IS NULL
        FOR UPDATE OF d`,
      [doseId, userId, chatId],
    );
    const current = found.rows[0]?.status;
    if (!current) return "That dose could not be found.";
    if (current === status) return `Already marked as ${status}.`;
    if (!["scheduled", "reminded", "missed"].includes(current)) {
      return "That dose has already been recorded.";
    }

    const now = deps.clock.now();
    await client.query(`UPDATE dose_events SET status = $2, resolved_at = $3 WHERE id = $1`, [
      doseId,
      status,
      now,
    ]);
    await writeAudit(client, {
      actorUserId: userId,
      action: "dose_resolved",
      targetTable: "dose_events",
      targetId: doseId,
      previousState: { status: current },
      newState: { status },
      source: "telegram",
    });
    return `Marked as ${status}.`;
  });

  await deps.telegram.answerCallbackQuery(callbackId, result);
}

export async function handleUpdate(update: TelegramUpdate, deps: HandlerDeps): Promise<void> {
  if (update.callback_query) {
    const query = update.callback_query;
    const chatId = query.message?.chat.id;
    if (query.data === CONSENT_CALLBACK && chatId !== undefined) {
      await handleConsentTap(deps, query.id, chatId);
      return;
    }
    const doseCallback = query.data?.match(DOSE_CALLBACK);
    if (doseCallback && chatId !== undefined) {
      await handleDoseTap(
        deps,
        query.id,
        chatId,
        doseCallback[1]!,
        doseCallback[2] as "taken" | "skipped",
      );
      return;
    }
    await deps.telegram.answerCallbackQuery(query.id);
    return;
  }

  const message = update.message;
  if (!message) return;
  const chatId = message.chat.id;
  const text = (message.text ?? "").trim();

  if (text.startsWith("/start")) {
    await handleStart(deps, chatId, text.split(/\s+/)[1]);
    return;
  }

  const userId = await findUserIdByChat(deps.pool, chatId);
  if (userId && !(await hasCurrentConsent(deps.pool, userId))) {
    await deps.telegram.sendMessage(chatId, CONSENT_TEXT, CONSENT_BUTTON);
    return;
  }
  await deps.telegram.sendMessage(
    chatId,
    "Sorry, I did not understand. Open the MediAlert app to manage your medicines.",
  );
}
