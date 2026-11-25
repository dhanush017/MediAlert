import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { SignJWT } from "jose";
import { verifyQStashRequest } from "./qstash.js";

const endpointUrl = "https://medialert.test/api/process-reminders";
const body = Buffer.from('{"tick":true}');
const currentKey = "current-test-signing-key-long-enough-for-hs256";
const nextKey = "next-test-signing-key-long-enough-for-hs256";

async function sign(
  key: string,
  options: { body?: Buffer; subject?: string; expiration?: string | null } = {},
): Promise<string> {
  const hash = createHash("sha256")
    .update(options.body ?? body)
    .digest("base64url");
  let token = new SignJWT({ body: hash })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("Upstash")
    .setSubject(options.subject ?? endpointUrl)
    .setIssuedAt();
  if (options.expiration !== null) token = token.setExpirationTime(options.expiration ?? "2m");
  return token.sign(new TextEncoder().encode(key));
}

function verificationOptions(signature: string | undefined, requestBody = body) {
  return {
    signature,
    body: requestBody,
    endpointUrl,
    currentSigningKey: currentKey,
    nextSigningKey: nextKey,
  };
}

test("QStash verification accepts either active signing key", async () => {
  assert.equal(await verifyQStashRequest(verificationOptions(await sign(currentKey))), true);
  assert.equal(await verifyQStashRequest(verificationOptions(await sign(nextKey))), true);
});

test("QStash verification rejects a changed body or endpoint", async () => {
  const signature = await sign(currentKey);
  assert.equal(
    await verifyQStashRequest(verificationOptions(signature, Buffer.from('{"tick":false}'))),
    false,
  );
  assert.equal(
    await verifyQStashRequest(
      verificationOptions(await sign(currentKey, { subject: "https://wrong.test" })),
    ),
    false,
  );
});

test("QStash verification requires a live expiry claim", async () => {
  assert.equal(
    await verifyQStashRequest(verificationOptions(await sign(currentKey, { expiration: "-1s" }))),
    false,
  );
  assert.equal(
    await verifyQStashRequest(verificationOptions(await sign(currentKey, { expiration: null }))),
    false,
  );
});

test("QStash verification rejects missing signatures and signing keys", async () => {
  assert.equal(await verifyQStashRequest(verificationOptions(undefined)), false);
  assert.equal(
    await verifyQStashRequest({
      ...verificationOptions(await sign(currentKey)),
      currentSigningKey: "",
      nextSigningKey: "",
    }),
    false,
  );
});
