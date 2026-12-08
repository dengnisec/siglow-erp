import { createHmac } from "node:crypto";

/**
 * IL helper from KaolaStd.Api.Sign (static assembly):
 * HMACSHA256(UTF8(secret)).ComputeHash(UTF8(body + timestamp)) → hex lower (64 chars).
 *
 * Phase 1.1 capture conflict: real Stage `Data-Signature` values are 32 hex chars,
 * with no timestamp header. Do NOT use this for live Stage calls.
 * See docs/integrations/pospanda/02-authentication.md.
 */
export function signPosPandaBody(body: string, timestamp: string, secret: string): string {
  if (!body) throw new Error("Sign: body required");
  if (!timestamp) throw new Error("Sign: timestamp required");
  if (!secret || !secret.trim()) throw new Error("Sign: secret required");
  const message = body + timestamp;
  return createHmac("sha256", Buffer.from(secret, "utf8"))
    .update(message, "utf8")
    .digest("hex")
    .toLowerCase();
}

/** Captured Stage signatures are 32 hex — unresolved vs IL Sign(); keep live off. */
export const LIVE_SIGNED_REQUESTS_ENABLED = false;
export const CAPTURED_DATA_SIGNATURE_HEX_LENGTH = 32;
