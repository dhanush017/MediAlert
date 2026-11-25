import { createHash } from "node:crypto";
import { jwtVerify } from "jose";

interface QStashVerificationOptions {
  signature: string | undefined;
  body: Buffer;
  endpointUrl: string;
  currentSigningKey: string;
  nextSigningKey: string;
}

/** Verifies QStash's signed URL, issuer, expiry, and hash of the original request bytes. */
export async function verifyQStashRequest(options: QStashVerificationOptions): Promise<boolean> {
  const { signature, body, endpointUrl, currentSigningKey, nextSigningKey } = options;
  if (!signature || !currentSigningKey || !nextSigningKey || !endpointUrl) return false;

  const bodyHash = createHash("sha256").update(body).digest("base64url");
  for (const signingKey of [currentSigningKey, nextSigningKey]) {
    try {
      const { payload } = await jwtVerify(signature, new TextEncoder().encode(signingKey), {
        algorithms: ["HS256"],
        issuer: "Upstash",
        subject: endpointUrl,
      });
      if (typeof payload.exp !== "number") continue;
      if (payload.body === bodyHash) return true;
    } catch {
      // Try the other active key; details are deliberately not exposed to the requestor.
    }
  }
  return false;
}
