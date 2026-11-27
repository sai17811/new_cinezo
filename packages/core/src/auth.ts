import { randomBytes, scrypt as derive, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
const scrypt = promisify(derive);
export async function passwordHash(password: string) {
  const salt = randomBytes(16).toString("hex");
  return (
    salt + ":" + ((await scrypt(password, salt, 64)) as Buffer).toString("hex")
  );
}
/** Constant-time check. A malformed stored hash returns false instead of throwing. */
export async function matches(password: string, stored: string) {
  const [salt = "", value = ""] = stored.split(":");
  const derived = (await scrypt(password, salt || "invalid-salt", 64)) as Buffer;
  const expected = Buffer.from(value, "hex");
  return expected.length === derived.length && timingSafeEqual(derived, expected);
}

/** A real scrypt hash to compare against when the account does not exist, so
 * unknown emails take as long as wrong passwords (no account enumeration). */
let decoy: Promise<string> | undefined;
export function decoyHash() {
  decoy ??= passwordHash(randomBytes(24).toString("hex"));
  return decoy;
}

import { createHmac, createDecipheriv } from "node:crypto";
// Provision using an authenticator seed encrypted with AES-256-GCM, stored as hex IV.tag.ciphertext.
export function totpStep(encrypted: string, code: string) {
  if (!/^\d{6}$/.test(code)) return null;
  const key = Buffer.from(process.env.MFA_ENCRYPTION_KEY ?? "", "hex");
  if (key.length !== 32) throw Error("Missing MFA encryption key");
  const [iv, tag, data] = encrypted
    .split(".")
    .map((x) => Buffer.from(x, "hex"));
  const decrypt = createDecipheriv("aes-256-gcm", key, iv);
  decrypt.setAuthTag(tag);
  const seed = Buffer.concat([decrypt.update(data), decrypt.final()]);
  const current = Math.floor(Date.now() / 30000);
  for (const step of [current, current - 1, current + 1]) {
    const buf = Buffer.alloc(8);
    buf.writeBigUInt64BE(BigInt(step));
    const digest = createHmac("sha1", seed).update(buf).digest(),
      offset = digest.at(-1)! & 15;
    const expected = String(
      (digest.readUInt32BE(offset) & 0x7fffffff) % 1000000,
    ).padStart(6, "0");
    if (timingSafeEqual(Buffer.from(code), Buffer.from(expected))) return step;
  }
  return null;
}

import { createCipheriv } from "node:crypto";
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function mfaKey() {
  const key = Buffer.from(process.env.MFA_ENCRYPTION_KEY ?? "", "hex");
  if (key.length !== 32) throw Error("Missing MFA encryption key");
  return key;
}
const base32 = (seed: Buffer) =>
  Array.from(seed, (n) => n.toString(2).padStart(8, "0")).join("").match(/.{5}/g)!.map((v) => BASE32[parseInt(v, 2)]).join("");

/** A new authenticator seed, encrypted the same way as provisioned staff (hex IV.tag.ciphertext). */
export function newTotpSecret() {
  const seed = randomBytes(20), iv = randomBytes(12);
  const enc = createCipheriv("aes-256-gcm", mfaKey(), iv);
  const body = Buffer.concat([enc.update(seed), enc.final()]);
  return [iv, enc.getAuthTag(), body].map((x) => x.toString("hex")).join(".");
}

/** The otpauth:// link an authenticator app scans, for an encrypted seed. */
export function totpUri(encrypted: string, account: string) {
  const [iv, tag, data] = encrypted.split(".").map((x) => Buffer.from(x, "hex"));
  const decrypt = createDecipheriv("aes-256-gcm", mfaKey(), iv);
  decrypt.setAuthTag(tag);
  const secret = base32(Buffer.concat([decrypt.update(data), decrypt.final()]));
  return { secret, uri: `otpauth://totp/${encodeURIComponent("Cinezo:" + account)}?issuer=Cinezo&secret=${secret}` };
}
