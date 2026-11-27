/** Cinezo staff authorization and database-backed throttling.
 * All store access is scoped by the store UUID from the route and the active staff session.
 * Never trust role or store ownership supplied by the browser.
 */
import type { Request } from "express";
import { z } from "zod";
import { pool } from "../../../../packages/db/src/index";
import { hash, Problem } from "../../../../packages/core/src/commerce";
import { readCookie } from "../middleware/requestSecurity";
import { storeRoleQuery } from "../../../../packages/core/src/roles";

export function createAccessControl() {
  const cookie = (req: Request, name: string) =>
    readCookie(req.headers.cookie, name);
  async function actor(req: Request) {
    const session = (
      await pool.query(
        "select staff_id from sessions where hash=$1 and expires>now()",
        [hash(cookie(req, "pilot_session"))],
      )
    ).rows[0];
    if (!session) throw new Problem(401, "Sign in");
    return session.staff_id as string;
  }
  async function member(req: Request, roles: string[]) {
    const user = await actor(req),
      store = z.uuid().parse(req.params.store);
    // Store membership or theatre-wide role (see packages/core/src/roles.ts).
    const role = (await pool.query(storeRoleQuery, [user, store])).rows[0]?.role;
    if (!roles.includes(role)) throw new Problem(403, "Store access required");
    return { user, role, store };
  }
  async function platform(req: Request, allowed: string[]) {
    const user = await actor(req);
    const r = await pool.query(
      "select 1 from platform_roles where staff_id=$1 and role=any($2::text[])",
      [user, allowed],
    );
    if (!r.rowCount) throw new Problem(403, "Platform permission required");
    return user;
  }
  /** Theatre admin for the `:theatre` route param. Cinezo platform admins do not get this implicitly. */
  async function theatreAdmin(req: Request) {
    const user = await actor(req),
      theatre = z.uuid().parse(req.params.theatre);
    const r = await pool.query(
      "select 1 from theatre_members where staff_id=$1 and theatre_id=$2 and role='admin'",
      [user, theatre],
    );
    if (!r.rowCount) throw new Problem(403, "Theatre admin access required");
    return { user, theatre };
  }
  async function throttle(key: string, maximum: number) {
    const r = await pool.query(
      `insert into auth_attempts values($1,now(),1) on conflict(key) do update set
   hits=case when auth_attempts.started<now()-interval '10 minutes' then 1 else auth_attempts.hits+1 end,
   started=case when auth_attempts.started<now()-interval '10 minutes' then now() else auth_attempts.started end returning hits`,
      [hash(key)],
    );
    if (r.rows[0].hits > maximum)
      throw new Problem(429, "Too many attempts. Try again later.");
  }
  return { cookie, actor, member, theatreAdmin, platform, throttle };
}
