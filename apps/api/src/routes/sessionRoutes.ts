/** Staff sessions and privileged MFA login. Public routes intentionally stay unchanged. */
import type { Router, Request, Response } from "express";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { pool } from "../../../../packages/db/src/index";
import { hash, Problem } from "../../../../packages/core/src/commerce";
import { decoyHash, matches, totpStep } from "../../../../packages/core/src/auth";
import { fixtureMode } from "../../../../packages/core/src/gateway";
import { devCodeStaff } from "../../../../packages/core/src/devCodes";
import { staffStoresQuery } from "../../../../packages/core/src/roles";

type StaffAccess = {
  throttle: (key: string, max: number) => Promise<void>;
  cookie: (req: Request, key: string) => string;
  actor: (req: Request) => Promise<string>;
};
async function startSession(res: Response, staffId: string) {
  const token = randomBytes(32).toString("hex");
  await pool.query(
    "insert into sessions(hash,staff_id,expires) values($1,$2,now()+interval '8 hours')",
    [hash(token), staffId],
  );
  res
    .cookie("pilot_session", token, {
      httpOnly: true,
      secure: !fixtureMode(),
      sameSite: "strict",
      path: "/api/v1",
      maxAge: 8 * 3600000,
    })
    .json({ ok: true });
}
export function registerSessionRoutes(api: Router, { throttle, cookie, actor }: StaffAccess) {
  // Local preview only: short sample codes printed by `npm run dev`.
  api.post("/login/code", async (req, res) => {
    if (!fixtureMode()) throw new Problem(404, "Unavailable");
    await throttle("login:" + req.ip, 80);
    const code = z.string().trim().min(4).max(32).parse(req.body.code);
    const staffId = devCodeStaff(code);
    if (!staffId) throw new Problem(401, "Sign-in failed");
    await startSession(res, staffId);
  });
  api.post("/login", async (req, res) => {
    await throttle("login:" + req.ip, 80);
    const body = z
      .object({
        email: z.email(),
        password: z.string().max(200),
        code: z.string().max(6).optional(),
      })
      .parse(req.body);
    await throttle("login-account:" + body.email.toLowerCase(), 15);
    const user = (
      await pool.query(
        "select id,password_hash,totp_secret from staff where email=$1",
        [body.email.toLowerCase()],
      )
    ).rows[0];
    // Always run one scrypt comparison so unknown emails cost the same time as wrong passwords.
    const valid = await matches(body.password, user?.password_hash ?? (await decoyHash()));
    if (!user || !valid) throw new Problem(401, "Sign-in failed");
    if (!fixtureMode()) {
      const privileged = await pool.query(
        "select staff_id from platform_roles where staff_id=$1 union select staff_id from memberships where staff_id=$1 and role='owner' union select staff_id from theatre_members where staff_id=$1 and role='admin'",
        [user.id],
      );
      if (privileged.rowCount || user.totp_secret) {
        const step =
          user.totp_secret && totpStep(user.totp_secret, body.code ?? "");
        if (
          !step ||
          !(
            await pool.query(
              "update staff set last_totp_step=$2 where id=$1 and (last_totp_step is null or last_totp_step<$2) returning id",
              [user.id, step],
            )
          ).rowCount
        )
          throw new Problem(401, "MFA verification required");
      }
    }
    await startSession(res, user.id);
  });
  api.post("/logout", async (req, res) => {
    await pool.query("delete from sessions where hash=$1", [
      hash(cookie(req, "pilot_session")),
    ]);
    res.clearCookie("pilot_session", { path: "/api/v1" }).json({ ok: true });
  });
  // Stores this person works in: their own memberships plus every store of a theatre they help run.
  api.get("/me", async (req, res) =>
    res.json(
      (
        await pool.query(`select * from (${staffStoresQuery}) mine order by theatre, name`, [
          await actor(req),
        ])
      ).rows,
    ),
  );
  api.get("/me/theatres", async (req, res) =>
    res.json(
      (
        await pool.query(
          "select tm.theatre_id,t.name,t.city,tm.role from theatre_members tm join theatres t on t.id=tm.theatre_id where tm.staff_id=$1 order by t.name",
          [await actor(req)],
        )
      ).rows,
    ),
  );
}
