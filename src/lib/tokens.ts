import { createHash, randomBytes } from "node:crypto";

/** 128 bits, URL-safe. The raw token only ever lives in the link we send. */
export function newToken() {
  return randomBytes(16).toString("base64url");
}

export function hashToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
