/**
 * Encryption for credentials Cinezo stores on a theatre's behalf (its Razorpay
 * key secret and webhook secret). AES-256-GCM with a key from CINEZO_SECRETS_KEY
 * (32 bytes, base64). The disposable local preview derives a key from PILOT_SECRET.
 * Sealed values are never sent back to any client.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

function secretsKey() {
  const raw = process.env.CINEZO_SECRETS_KEY;
  if (raw) {
    const key = Buffer.from(raw, "base64");
    if (key.length !== 32) throw Error("CINEZO_SECRETS_KEY must be 32 bytes, base64-encoded");
    return key;
  }
  if (process.env.APP_ENV === "local" && process.env.PILOT_SECRET)
    return createHash("sha256").update("cinezo-secrets:" + process.env.PILOT_SECRET).digest();
  throw Error("CINEZO_SECRETS_KEY is required to store payment credentials");
}

export function seal(plain: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secretsKey(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv, cipher.getAuthTag(), data].map((part) => (typeof part === "string" ? part : part.toString("base64url"))).join(".");
}

export function unseal(sealed: string) {
  const [version, iv, tag, data] = sealed.split(".");
  if (version !== "v1" || !iv || !tag || !data) throw Error("Unreadable stored credential");
  const decipher = createDecipheriv("aes-256-gcm", secretsKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
}
