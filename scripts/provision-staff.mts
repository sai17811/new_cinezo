import { createCipheriv, randomBytes } from "node:crypto";
import { pool, migrate, transaction } from "../packages/db/src/index";
import { passwordHash } from "../packages/core/src/auth";
import { z } from "zod";
const email = z.email().parse(process.env.STAFF_EMAIL).toLowerCase(),
  role = z
    .enum(["admin", "finance", "support", "store-owner"])
    .parse(process.env.STAFF_ROLE);
const password = z.string().min(14).max(200).parse(process.env.STAFF_PASSWORD);
const key = Buffer.from(process.env.MFA_ENCRYPTION_KEY ?? "", "hex");
if (key.length !== 32) throw Error("32-byte MFA encryption key required");
const seed = randomBytes(20),
  iv = randomBytes(12),
  enc = createCipheriv("aes-256-gcm", key, iv),
  body = Buffer.concat([enc.update(seed), enc.final()]);
const secret = [iv, enc.getAuthTag(), body]
  .map((x) => x.toString("hex"))
  .join(".");
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const bits = Array.from(seed, (n) => n.toString(2).padStart(8, "0")).join("");
const base32 = bits
  .match(/.{5}/g)!
  .map((v) => alphabet[parseInt(v, 2)])
  .join("");
try {
  await migrate();
  const pw = await passwordHash(password);
  await transaction(async (c) => {
    const staff = await c.query(
      "insert into staff(email,password_hash,totp_secret) values($1,$2,$3) returning id",
      [email, pw, secret],
    );
    if (role !== "store-owner")
      await c.query("insert into platform_roles values($1,$2)", [
        staff.rows[0].id,
        role,
      ]);
  });
  console.log(
    "Private authenticator enrolment URI (deliver once to the named operator):",
    "otpauth://totp/" +
      encodeURIComponent("Cinezo:" + email) +
      "?issuer=Cinezo&secret=" +
      base32,
  );
} finally {
  await pool.end();
}
