/**
 * One-time invite links for theatre staff. The link carries a random token; only its hash is
 * stored. Accepting creates the account (or adds the role to an existing account after its
 * password, and authenticator code if it has one, are confirmed). Theatre admins and store
 * managers must enrol an authenticator app while accepting, because staging and production
 * require one at sign-in for those roles.
 */
import { randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { pool, transaction } from "../../db/src/index";
import { hash, Problem } from "./commerce";
import { matches, newTotpSecret, passwordHash, totpStep, totpUri } from "./auth";
import { fixtureMode } from "./gateway";

export type InviteRole = "theatre_admin" | "theatre_runner" | "manager" | "kitchen" | "store_runner";
export const roleNames: Record<InviteRole, string> = {
  theatre_admin: "Theatre admin", theatre_runner: "Runner", manager: "Store manager", kitchen: "Kitchen staff", store_runner: "Store runner",
};
const privileged = (role: InviteRole) => role === "theatre_admin" || role === "manager";
/** Outside the local preview, admins and managers can't sign in without an authenticator. */
const mfaRequired = (role: InviteRole) => privileged(role) && !fixtureMode();
const INVITE_DAYS = 7;

/** Give an account its role. Refuses a different role at the same theatre or store. */
export async function attachRole(c: PoolClient, staff: string, target: { role: InviteRole; theatre: string; store: string | null }) {
  if (target.role === "theatre_admin" || target.role === "theatre_runner") {
    const role = target.role === "theatre_admin" ? "admin" : "runner";
    const existing = (await c.query("select role from theatre_members where staff_id=$1 and theatre_id=$2", [staff, target.theatre])).rows[0];
    if (existing && existing.role !== role) throw new Problem(409, `That person is already a theatre ${existing.role} here`);
    if (!existing) await c.query("insert into theatre_members(staff_id,theatre_id,role) values($1,$2,$3)", [staff, target.theatre, role]);
    return;
  }
  const role = { manager: "owner", kitchen: "kitchen", store_runner: "runner" }[target.role];
  const existing = (await c.query("select role from memberships where staff_id=$1 and store_id=$2", [staff, target.store])).rows[0];
  if (existing && existing.role !== role) throw new Problem(409, "That person already has a different role at this store");
  if (!existing) await c.query("insert into memberships values($1,$2,$3)", [staff, target.store, role]);
}

/** Create an invite and return its one-time token. Replaces a live invite for the same person and role. */
export async function createInvite(
  c: PoolClient,
  input: { email: string; role: InviteRole; theatre: string; store?: string | null; actor: string | null },
) {
  const email = input.email.trim().toLowerCase();
  const store = input.store ?? null;
  if ((input.role === "theatre_admin" || input.role === "theatre_runner") !== (store === null))
    throw new Problem(400, "Choose a store for store roles");
  await c.query(
    `update staff_invites set revoked_at=now() where email=$1 and theatre_id=$2 and coalesce(store_id,theatre_id)=coalesce($3::uuid,$2) and role=$4
       and accepted_at is null and revoked_at is null`,
    [email, input.theatre, store, input.role],
  );
  const token = randomBytes(32).toString("hex");
  const row = (
    await c.query(
      `insert into staff_invites(token_hash,email,theatre_id,store_id,role,mfa_secret,issued_by,expires)
       values($1,$2,$3,$4,$5,$6,$7,now()+make_interval(days=>$8)) returning id,expires`,
      [hash(token), email, input.theatre, store, input.role, mfaRequired(input.role) ? newTotpSecret() : null, input.actor, INVITE_DAYS],
    )
  ).rows[0];
  await c.query("insert into audit_log(actor,action,entity) values($1,$2,$3)", [input.actor, "invite_created " + input.role, row.id]);
  return { id: row.id as string, token, expires: row.expires as string };
}

async function liveInvite(q: Pick<PoolClient, "query">, token: string, lock = false) {
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Problem(404, "This invite link isn't valid");
  const invite = (
    await q.query(
      `select i.*, t.name as theatre_name, s.name as store_name from staff_invites i join theatres t on t.id=i.theatre_id
       left join stores s on s.id=i.store_id where i.token_hash=$1${lock ? " for update of i" : ""}`,
      [hash(token)],
    )
  ).rows[0];
  if (!invite) throw new Problem(404, "This invite link isn't valid");
  if (invite.accepted_at) throw new Problem(409, "This invite has already been used. Sign in instead.");
  if (invite.revoked_at) throw new Problem(409, "This invite was replaced or cancelled. Ask for a new link.");
  if (new Date(invite.expires) <= new Date()) throw new Problem(409, "This invite has expired. Ask for a new link.");
  return invite;
}

/** What the join page shows. The token holder sees the authenticator secret to enrol. */
export async function inviteDetails(token: string) {
  const invite = await liveInvite(pool, token);
  const account = (await pool.query("select totp_secret is not null as mfa from staff where email=$1", [invite.email])).rows[0];
  return {
    email: invite.email as string,
    role: invite.role as InviteRole,
    role_name: roleNames[invite.role as InviteRole],
    theatre: invite.theatre_name as string,
    store: invite.store_name as string | null,
    expires: invite.expires as string,
    existing_account: Boolean(account),
    existing_mfa: Boolean(account?.mfa),
    // New accounts for admin and manager roles enrol this authenticator before the account exists.
    enrol: !account && invite.mfa_secret ? totpUri(invite.mfa_secret, invite.email) : null,
  };
}

export async function acceptInvite(input: { token: string; password: string; code?: string }) {
  return transaction(async (c) => {
    const invite = await liveInvite(c, input.token, true);
    const account = (await c.query("select id,password_hash,totp_secret from staff where email=$1 for update", [invite.email])).rows[0];
    let staffId: string;
    if (account) {
      // Adding a role to an existing account: prove it's theirs with their own password and code.
      if (!(await matches(input.password, account.password_hash))) throw new Problem(403, "That password doesn't match the existing account");
      if (account.totp_secret && !totpStep(account.totp_secret, input.code ?? "")) throw new Problem(403, "Enter the current code from your authenticator app");
      if (mfaRequired(invite.role) && !account.totp_secret)
        throw new Problem(409, "This account has no authenticator set up. Ask Cinezo support to add one before accepting.");
      staffId = account.id;
    } else {
      if (input.password.length < 12) throw new Problem(400, "Choose a password of at least 12 characters");
      let totp: string | null = null, step: number | null = null;
      if (invite.mfa_secret) {
        // The first code proves the authenticator app was set up correctly.
        step = totpStep(invite.mfa_secret, input.code ?? "");
        if (!step) throw new Problem(400, "That code didn't match. Scan the QR code again and enter the current 6-digit code.");
        totp = invite.mfa_secret;
      }
      staffId = (
        await c.query("insert into staff(email,password_hash,totp_secret,last_totp_step) values($1,$2,$3,$4) returning id", [
          invite.email, await passwordHash(input.password), totp, step,
        ])
      ).rows[0].id;
    }
    await attachRole(c, staffId, { role: invite.role, theatre: invite.theatre_id, store: invite.store_id });
    await c.query("update staff_invites set accepted_at=now(),accepted_by=$2 where id=$1", [invite.id, staffId]);
    await c.query("insert into audit_log(actor,action,entity) values($1,'invite_accepted',$2)", [staffId, invite.id]);
    return { email: invite.email as string, role_name: roleNames[invite.role as InviteRole], theatre: invite.theatre_name as string, store: invite.store_name as string | null };
  });
}

export async function theatreInvites(theatre: string) {
  return (
    await pool.query(
      `select i.id,i.email,i.role,s.name as store,i.created,i.expires,i.accepted_at,i.revoked_at,
         case when i.accepted_at is not null then 'accepted' when i.revoked_at is not null then 'cancelled'
              when i.expires<=now() then 'expired' else 'pending' end as status
       from staff_invites i left join stores s on s.id=i.store_id where i.theatre_id=$1 order by i.created desc limit 100`,
      [theatre],
    )
  ).rows.map((r) => ({ ...r, role_name: roleNames[r.role as InviteRole] }));
}

export async function revokeInvite(theatre: string, id: string, actor: string) {
  await transaction(async (c) => {
    const r = await c.query(
      "update staff_invites set revoked_at=now() where id=$1 and theatre_id=$2 and accepted_at is null and revoked_at is null returning id",
      [id, theatre],
    );
    if (!r.rowCount) throw new Problem(409, "Only a pending invite can be cancelled");
    await c.query("insert into audit_log(actor,action,entity) values($1,'invite_cancelled',$2)", [actor, id]);
  });
}
