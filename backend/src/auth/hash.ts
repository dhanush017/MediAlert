import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import bcrypt from "bcryptjs";

const BCRYPT_COST = 12;

function deriveScrypt(
  password: string,
  salt: Buffer,
  n: number,
  r: number,
  p: number,
): Promise<Buffer> {
  const keyLength = 64;
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLength, { N: n, r, p, maxmem: 128 * n * r * 2 }, (err, key) =>
      err ? reject(err) : resolve(key),
    );
  });
}

/** Creates a bcrypt hash for new accounts. */
export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_COST);
}

/** Accepts bcrypt hashes and upgrades compatibility with accounts created by older scrypt builds. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  if (/^\$2[aby]\$/.test(stored)) {
    return bcrypt.compare(password, stored);
  }

  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;

  const n = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const salt = Buffer.from(parts[4] ?? "", "base64");
  const expected = Buffer.from(parts[5] ?? "", "base64");
  if (n < 2 || n > 1 << 18 || r < 1 || r > 32 || p < 1 || p > 16 || salt.length < 8) {
    return false;
  }

  const actual = await deriveScrypt(password, salt, n, r, p);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Used only by compatibility tests that need a deterministic scrypt fixture. */
export async function legacyScryptHash(password: string): Promise<string> {
  const n = 1 << 15;
  const r = 8;
  const p = 1;
  const salt = randomBytes(16);
  const key = await deriveScrypt(password, salt, n, r, p);
  return ["scrypt", n, r, p, salt.toString("base64"), key.toString("base64")].join("$");
}
