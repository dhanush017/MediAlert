import { randomBytes } from "node:crypto";
import type { Db } from "./db.js";
import { hashToken } from "./auth/tokens.js";

export type LinkPurpose = "telegram_link" | "caregiver_invite";

export const TELEGRAM_LINK_TTL_MINUTES = 10;
export const CAREGIVER_INVITE_TTL_HOURS = 24;

/** A 12-character URL-safe code. Telegram accepts this as a /start parameter. */
export function newLinkCode(): string {
  return randomBytes(9).toString("base64url");
}

/** Stores a hashed code for the user and returns the plain code. The plain code is shown once. */
export async function createLinkCode(
  db: Db,
  userId: string,
  purpose: LinkPurpose,
  expiresAt: Date,
): Promise<string> {
  const code = newLinkCode();
  await db.query(
    `INSERT INTO link_codes (user_id, purpose, code_hash, expires_at) VALUES ($1, $2, $3, $4)`,
    [userId, purpose, hashToken(code), expiresAt],
  );
  return code;
}
