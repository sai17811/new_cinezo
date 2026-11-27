import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../shared/api";
import Chrome from "../shared/chrome";
import StoreConsole, { type Membership } from "../dashboard/StoreConsole";
import TheatreConsole, { type TheatreRole } from "../dashboard/TheatreConsole";
import { Navigate, useLocation } from "react-router-dom";

/** Staff entry: sign-in card, then the theatre console, store console or admin control center. */
export default function Staff() {
  const client = useQueryClient();
  const { pathname } = useLocation();
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const me = useQuery({ queryKey: ["me"], queryFn: () => api<Membership[]>("/me"), retry: false });
  const platform = useQuery({ queryKey: ["platform-roles"], queryFn: () => api<{ role: string }[]>("/platform/roles"), enabled: me.isSuccess, retry: false });
  const theatres = useQuery({ queryKey: ["my-theatres"], queryFn: () => api<TheatreRole[]>("/me/theatres"), enabled: me.isSuccess, retry: false });
  const theatreAdmin = Boolean(theatres.data?.some((t) => t.role === "admin"));
  const config = useQuery({ queryKey: ["config"], queryFn: () => api<{ payments: string }>("/health") });
  const localPreview = config.data?.payments === "local-fixture";

  async function signIn(path: string, body: Record<string, FormDataEntryValue>) {
    setMsg("");
    setBusy(true);
    try {
      await api(path, "POST", body);
      await client.invalidateQueries();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const signOut = async () => {
    await api("/logout", "POST").catch(() => undefined);
    client.clear();
    await me.refetch();
  };

  if (me.isSuccess && theatres.isPending) return <Chrome><div className="workspace-page"><p className="route-loading" role="status">Loading Cinezo…</p></div></Chrome>;
  // Theatre admins land on their theatre; /owner opens any of its store consoles.
  if (me.isSuccess && theatreAdmin && pathname !== "/owner")
    return <TheatreConsole theatres={theatres.data ?? []} onSignOut={signOut} />;
  if (me.isSuccess && me.data.length > 0)
    return <StoreConsole memberships={me.data} platformAccess={Boolean(platform.data?.length)} theatreAccess={theatreAdmin} onSignOut={signOut} />;
  if (me.isSuccess && platform.data?.length) return <Navigate to="/admin" replace />;
  if (me.isPending) return <Chrome><div className="workspace-page"><p className="route-loading" role="status">Loading Cinezo…</p></div></Chrome>;

  return (
    <Chrome>
      <div className="workspace-page">
        <div className="workspace-signin">
          <div className="workspace-signin-intro"><p className="workspace-eyebrow">CINEZO · OPERATIONS</p><h1>Welcome back.</h1><p>Sign in to manage orders, fulfilment and your cinema team.</p></div>
          {me.isSuccess && <p>Your account has no store or platform access yet.</p>}
          {localPreview && (
            <form onSubmit={(e) => { e.preventDefault(); void signIn("/login/code", Object.fromEntries(new FormData(e.currentTarget))); }}>
              <label>
                Sign-in code (local preview){" "}
                <input name="code" required autoComplete="off" placeholder="e.g. THEATRE-1" />
              </label>
              <button type="submit" disabled={busy}>Sign in with code</button>
            </form>
          )}
          <form onSubmit={(e) => { e.preventDefault(); void signIn("/login", Object.fromEntries(new FormData(e.currentTarget))); }}>
            <label>Email <input type="email" name="email" required /></label>
            <label>Password <input type="password" name="password" required /></label>
            <label>Authenticator code <input name="code" maxLength={6} inputMode="numeric" /></label>
            <button type="submit" disabled={busy}>Sign in</button>
          </form>
          <p role="alert">{msg}</p>
        </div>
      </div>
    </Chrome>
  );
}
