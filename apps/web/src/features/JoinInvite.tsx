/**
 * Join page for an invite link (/staff/join#<token>). New people set a password; theatre
 * admins and store managers also scan an authenticator QR and confirm a code. People who
 * already have a Cinezo account confirm with their existing password (and code).
 */
import React, { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import QRCode from "qrcode";
import { api } from "../shared/api";

type Invite = {
  email: string; role_name: string; theatre: string; store: string | null; expires: string;
  existing_account: boolean; existing_mfa: boolean; enrol: { secret: string; uri: string } | null;
};

export default function JoinInvite() {
  const token = location.hash.slice(1);
  const invite = useQuery({ queryKey: ["invite", token], queryFn: () => api<Invite>(`/invites/${encodeURIComponent(token)}`), retry: false, enabled: Boolean(token) });
  const [qr, setQr] = useState("");
  const [msg, setMsg] = useState(""), [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ role_name: string; theatre: string; store: string | null } | null>(null);
  useEffect(() => {
    if (invite.data?.enrol) void QRCode.toDataURL(invite.data.enrol.uri, { margin: 1, width: 220 }).then(setQr);
  }, [invite.data?.enrol]);

  const i = invite.data;
  const where = i ? (i.store ? `${i.store} · ${i.theatre}` : i.theatre) : "";
  return (
    <div className="workspace-signin join-invite">
      <p className="workspace-eyebrow">CINEZO · JOIN YOUR TEAM</p>
      {!token ? <><h1>Invite link incomplete</h1><p>Open the full link you were sent.</p></>
        : invite.isPending ? <p role="status">Checking your invite…</p>
        : invite.error ? <><h1>Can't use this invite</h1><p role="alert">{invite.error.message}</p><a className="workspace-link" href="/staff">Go to staff sign in</a></>
        : done ? (
          <>
            <h1>You're in.</h1>
            <p>You're now {done.role_name.toLowerCase()} at {done.store ? `${done.store}, ` : ""}{done.theatre}. Sign in with your email and password{i?.enrol || i?.existing_mfa ? ", plus a new code from your authenticator app (each code works only once, so wait for the next one)" : ""}.</p>
            <a className="workspace-link" href="/staff">Sign in</a>
          </>
        ) : i && (
          <>
            <h1>Join {i.theatre}</h1>
            <p>You've been invited as <strong>{i.role_name}</strong>{i.store ? <> at <strong>{i.store}</strong></> : null}. This invite is for <strong>{i.email}</strong>.</p>
            <form onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              if (!i.existing_account && f.get("password") !== f.get("confirm")) { setMsg("The two passwords don't match."); return; }
              setMsg(""); setBusy(true);
              try {
                setDone(await api(`/invites/accept`, "POST", { token, password: f.get("password"), code: (f.get("code") as string) || undefined }));
              } catch (err) { setMsg((err as Error).message); } finally { setBusy(false); }
            }}>
              {i.existing_account ? (
                <p className="dash-muted">You already have a Cinezo account. Confirm it's you to add this role.</p>
              ) : null}
              <label>{i.existing_account ? "Your current password" : "Choose a password (12+ characters)"}
                <input name="password" type="password" required minLength={i.existing_account ? 1 : 12} autoComplete={i.existing_account ? "current-password" : "new-password"} />
              </label>
              {!i.existing_account && <label>Repeat the password<input name="confirm" type="password" required minLength={12} autoComplete="new-password" /></label>}
              {i.enrol && (
                <div className="join-mfa">
                  <strong>Set up your authenticator app</strong>
                  <small>{i.role_name}s sign in with a code from an app such as Google Authenticator or Microsoft Authenticator. Scan this, then enter the 6-digit code it shows.</small>
                  {qr && <img src={qr} alt="Authenticator setup QR code" width={180} height={180} />}
                  <small>Can't scan? Enter this key in the app: <code>{i.enrol.secret.match(/.{1,4}/g)?.join(" ")}</code></small>
                </div>
              )}
              {(i.enrol || i.existing_mfa) && (
                <label>{i.enrol ? "Code from the app" : "Code from your authenticator app"}
                  <input name="code" inputMode="numeric" pattern="\d{6}" maxLength={6} required autoComplete="one-time-code" />
                </label>
              )}
              <button type="submit" disabled={busy}>{busy ? "Joining…" : "Accept invite"}</button>
            </form>
            <p role="alert">{msg}</p>
          </>
        )}
    </div>
  );
}
