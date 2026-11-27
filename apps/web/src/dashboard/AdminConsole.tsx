/**
 * Cinezo control center. Cinezo sells software to theatres on monthly plans:
 * admins onboard theatres and manage subscriptions; theatres run their own
 * stores, runners and menus. Finance records subscription payments.
 */
import React, { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, money } from "../shared/api";
import Chrome from "../shared/chrome";
import { Icon } from "./icons";
import { BarList, TrendChart, type Point } from "./charts";
import { Card, DashShell, Empty, Segmented, StatTile, StatusPill, periodDelta, rupeesShort, timeAgo, useView, type NavGroup } from "./Shell";
import { SubscriptionPill } from "./TheatreConsole";
import { InviteLink } from "./InviteLink";

type Flag = { name: string; enabled: boolean };
type Plan = { id: string; name: string; monthly_paise: number; max_stores: number | null };
type Theatre = {
  id: string; name: string; city: string; created: string; status: string | null; period_end: string | null;
  plan_id: string | null; plan: string | null; monthly_paise: number | null; max_stores: number | null;
  stores: number; runners: number; admins: string | null; orders_14d: number; gross_14d: number; outstanding: number;
};
type Invoice = { id: string; theatre: string; plan: string; amount: number; period_start: string; due: string; status: string };
type Theatres = { theatres: Theatre[]; open_invoices: Invoice[] };
type Overview = {
  daily: { day: string; orders: number; gross: number }[];
  stores: { id: string; name: string; theatre: string; accepting: boolean; orders: number; gross: number; open: number; issues: number }[];
  recent: { code: string; store: string; state: string; total: number; method: string; created: string }[];
  states: Record<string, number>;
  people: { staff: number; theatres: number; seats: number };
};
type Exec = (action: () => Promise<unknown>, success: string) => Promise<boolean>;

const dayLabel = (d: string, long = false) =>
  new Date(d + "T00:00:00").toLocaleDateString("en-IN", long ? { weekday: "short", day: "numeric", month: "short" } : { day: "numeric", month: "short" });
const dateLabel = (d: string) => new Date(d + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
// Monthly recurring revenue counts paying theatres; trials and cancellations pay nothing.
const paying = (t: Theatre) => t.status === "active" || t.status === "past_due";

export default function AdminConsole({ initial = "overview" }: { initial?: string }) {
  const qc = useQueryClient();
  const roles = useQuery({ queryKey: ["platform-roles"], queryFn: () => api<{ role: string }[]>("/platform/roles"), retry: false });
  const names = roles.data?.map((r) => r.role) ?? [];
  const admin = names.includes("admin"), finance = names.includes("finance"), access = names.length > 0;
  const views = ["overview", "theatres", "billing", ...(admin ? ["onboarding", "controls"] : [])];
  const [view, go] = useView(initial === "finance" ? "billing" : initial, views);
  const overview = useQuery({ queryKey: ["platform-overview"], queryFn: () => api<Overview>("/platform/overview"), enabled: access, refetchInterval: 30000 });
  const theatres = useQuery({ queryKey: ["platform-theatres"], queryFn: () => api<Theatres>("/platform/theatres"), enabled: access, refetchInterval: 30000 });
  const plans = useQuery({ queryKey: ["plans"], queryFn: () => api<Plan[]>("/platform/plans"), enabled: access });
  const flags = useQuery({ queryKey: ["flags"], queryFn: () => api<Flag[]>("/platform/flags"), enabled: admin });
  const config = useQuery({ queryKey: ["config"], queryFn: () => api<{ payments: string }>("/health") });
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);

  const execute: Exec = async (action, success) => {
    if (pending) return false;
    setPending(true);
    setNotice("");
    try {
      await action();
      await qc.invalidateQueries();
      setNotice(success);
      return true;
    } catch (error) {
      setNotice((error as Error).message);
      return false;
    } finally {
      setPending(false);
    }
  };
  const signOut = async () => {
    await api("/logout", "POST").catch(() => undefined);
    qc.clear();
    location.assign("/staff");
  };

  if (roles.isPending) return <Chrome><div className="workspace-page"><p className="route-loading" role="status">Checking access…</p></div></Chrome>;
  if (!access)
    return (
      <Chrome>
        <div className="workspace-page">
          <div className="workspace-signin">
            <p className="workspace-eyebrow">CINEZO · CONTROL CENTER</p>
            <h1>Admin access required</h1>
            <p>Sign in with a Cinezo platform account (for the local preview, use code ADMIN-1000).</p>
            <a className="workspace-link" href="/staff">Go to staff sign in</a>
          </div>
        </div>
      </Chrome>
    );

  const list = theatres.data?.theatres ?? [];
  const openInvoices = theatres.data?.open_invoices ?? [];
  const groups: NavGroup[] = [
    { title: "Overview", items: [
      { id: "overview", label: "Dashboard", icon: "overview" },
      { id: "theatres", label: "Theatres", icon: "theatre", badge: list.length || undefined },
    ] },
    { title: "Subscriptions", items: [
      { id: "billing", label: "Billing", icon: "finance", badge: openInvoices.length || undefined },
      ...(admin ? [{ id: "onboarding", label: "Onboard a theatre", icon: "plus" as const }] : []),
    ] },
    ...(admin ? [{ title: "Platform", items: [{ id: "controls", label: "Service controls", icon: "controls" as const }] }] : []),
  ];
  const titles: Record<string, [string, string]> = {
    overview: ["Platform overview", "Orders and sales across every theatre on Cinezo."],
    theatres: ["Theatres", "Every subscribed theatre, its plan and how it is using Cinezo."],
    billing: ["Billing", "Monthly recurring revenue, plans and unpaid invoices."],
    onboarding: ["Onboard a theatre", "Create the theatre and its admin. The theatre adds its own stores and runners."],
    controls: ["Service controls", "Platform-wide switches. Changes take effect immediately."],
  };
  const [title, subtitle] = titles[view];
  return (
    <DashShell
      area="Admin"
      groups={groups}
      view={view}
      go={go}
      user={{ name: "Cinezo admin", role: names.join(" · ") }}
      onSignOut={signOut}
      title={title}
      subtitle={subtitle}
      actions={(view === "overview" || view === "theatres") && admin ? <button type="button" className="btn" onClick={() => go("onboarding")}><Icon name="plus" /> Onboard theatre</button> : undefined}
    >
      <p className={"notice" + (/fail|unavail|error|denied|required|invalid|must|allows|choose|no cinezo/i.test(notice) ? " bad" : "")} role="status">{notice || theatres.error?.message || ""}</p>
      {view === "overview" && <OverviewView data={overview.data} theatres={list} go={go} />}
      {view === "theatres" && <TheatresView theatres={theatres.data} plans={plans.data ?? []} admin={admin} pending={pending} execute={execute} />}
      {view === "billing" && <BillingView theatres={theatres.data} canRecord={admin || finance} pending={pending} execute={execute} />}
      {view === "onboarding" && <Onboarding plans={plans.data ?? []} localPreview={config.data?.payments === "local-fixture"} pending={pending} execute={execute} go={go} />}
      {view === "controls" && <Controls flags={flags.data} pending={pending} execute={execute} />}
    </DashShell>
  );
}

function OverviewView({ data, theatres, go }: { data?: Overview; theatres: Theatre[]; go: (v: string) => void }) {
  const [metric, setMetric] = useState<"gross" | "orders">("gross");
  if (!data) return <p className="dash-muted">Loading platform figures…</p>;
  const gross = data.daily.map((d) => d.gross), orders = data.daily.map((d) => d.orders);
  const total = gross.reduce((a, b) => a + b, 0), count = orders.reduce((a, b) => a + b, 0);
  const mrr = theatres.filter(paying).reduce((n, t) => n + (t.monthly_paise ?? 0), 0);
  const trials = theatres.filter((t) => t.status === "trial").length;
  const openNow = data.stores.reduce((n, s) => n + s.open, 0), issues = data.stores.reduce((n, s) => n + s.issues, 0);
  const points: Point[] = data.daily.map((d) => ({ label: dayLabel(d.day), full: dayLabel(d.day, true), value: metric === "gross" ? d.gross : d.orders }));
  const stateOrder = ["HELD", "RECEIVED", "PREPARING", "READY", "OUT_FOR_DELIVERY", "DELIVERED", "COLLECTED", "CANCELLED"];
  const stateNames: Record<string, string> = { HELD: "For the interval", RECEIVED: "New", PREPARING: "Preparing", READY: "Ready", OUT_FOR_DELIVERY: "Out for delivery", DELIVERED: "Delivered", COLLECTED: "Collected", CANCELLED: "Cancelled" };
  return (
    <>
      <div className="grid kpi">
        <StatTile label="Monthly recurring revenue" value={rupeesShort(mrr)} icon="rupee" note={`${theatres.filter(paying).length} paying · ${trials} on trial`} />
        <StatTile label="Theatre food sales · 14 days" value={rupeesShort(total)} icon="reports" delta={periodDelta(gross)} note="Theatres keep 100%" spark={gross} />
        <StatTile label="Paid orders · 14 days" value={String(count)} icon="bag" delta={periodDelta(orders)} note="vs previous week" spark={orders} />
        <StatTile label="Open orders now" value={String(openNow)} icon="clock" note={issues ? `${issues} open customer issue${issues === 1 ? "" : "s"}` : `${data.stores.length} stores across ${data.people.theatres} theatres`} />
      </div>
      <div className="grid two">
        <Card title={metric === "gross" ? "Food sales" : "Paid orders"} subtitle="All theatres, last 14 days (IST)" action={<Segmented label="Chart measure" value={metric} onChange={setMetric} options={[["gross", "Sales"], ["orders", "Orders"]]} />}>
          <TrendChart points={points} name={metric === "gross" ? "Food sales" : "Paid orders"} format={metric === "gross" ? rupeesShort : (v) => String(Math.round(v))} />
        </Card>
        <Card title="Sales by theatre" subtitle="Last 14 days" action={<button type="button" className="card-link" onClick={() => go("theatres")}>All theatres <Icon name="arrow" size={14} /></button>}>
          <BarList rows={[...theatres].sort((a, b) => b.gross_14d - a.gross_14d).map((t) => ({ label: t.name, value: t.gross_14d, note: `${t.orders_14d} orders` }))} format={rupeesShort} empty="No theatres yet" />
        </Card>
      </div>
      <div className="grid two">
        <Card title="Recent orders" subtitle="Latest paid orders across the platform">
          {data.recent.length === 0 ? <Empty title="No orders yet" /> : (
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Order</th><th>Store</th><th className="num">Total</th><th>Status</th><th>Placed</th></tr></thead>
                <tbody>{data.recent.map((o) => (
                  <tr key={o.code}>
                    <td><span className="code">{o.code}</span><span className="cell-sub">{o.method === "pickup" ? "Counter pickup" : "Seat delivery"}</span></td>
                    <td>{o.store}</td>
                    <td className="num">{money(o.total)}</td>
                    <td><StatusPill state={o.state} /></td>
                    <td>{timeAgo(o.created)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title="Order pipeline" subtitle="All paid orders by current stage">
          <BarList rows={stateOrder.filter((s) => data.states[s]).map((s) => ({ label: stateNames[s], value: data.states[s] }))} format={(v) => String(v)} />
        </Card>
      </div>
    </>
  );
}

function TheatresView({ theatres, plans, admin, pending, execute }: { theatres?: Theatres; plans: Plan[]; admin: boolean; pending: boolean; execute: Exec }) {
  if (!theatres) return <p className="dash-muted">Loading theatres…</p>;
  const list = theatres.theatres;
  return (
    <Card title={`${list.length} theatre${list.length === 1 ? "" : "s"}`} subtitle="Stores and runners are added by each theatre itself">
      {list.length === 0 ? <Empty title="No theatres yet">Use “Onboard a theatre” to add the first one.</Empty> : (
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>Theatre</th><th>Plan</th><th>Subscription</th><th className="num">Stores</th><th className="num">Runners</th><th className="num">Orders · 14d</th><th className="num">Sales · 14d</th></tr></thead>
            <tbody>{list.map((t) => (
              <tr key={t.id}>
                <td><strong>{t.name}</strong><span className="cell-sub">{t.city}{t.admins ? ` · ${t.admins}` : ""}</span></td>
                <td>
                  {admin ? (
                    <select aria-label={`Plan for ${t.name}`} value={t.plan_id ?? ""} disabled={pending || !t.plan_id} onChange={(e) => {
                      const plan = plans.find((p) => p.id === e.target.value);
                      if (!plan || !window.confirm(`Move ${t.name} to ${plan.name} (${money(plan.monthly_paise)} / month)?`)) return;
                      void execute(() => api(`/platform/theatres/${t.id}/subscription`, "PATCH", { plan: plan.id }), `${t.name} is now on ${plan.name}.`);
                    }}>
                      {plans.map((p) => <option key={p.id} value={p.id}>{p.name} · {money(p.monthly_paise)}</option>)}
                    </select>
                  ) : t.plan ?? "—"}
                </td>
                <td>
                  <SubscriptionPill status={t.status} />
                  {admin && t.status && (
                    <select aria-label={`Subscription status for ${t.name}`} className="cell-sub" value={t.status} disabled={pending} onChange={(e) => {
                      const status = e.target.value;
                      if (status === "cancelled" && !window.confirm(`Cancel ${t.name}'s subscription? Its customers will no longer be able to order.`)) return;
                      void execute(() => api(`/platform/theatres/${t.id}/subscription`, "PATCH", { status }), `${t.name}: subscription ${status.replace("_", " ")}.`);
                    }}>
                      <option value="trial">Trial</option><option value="active">Active</option><option value="past_due">Past due</option><option value="cancelled">Cancelled</option>
                    </select>
                  )}
                </td>
                <td className="num">{t.max_stores ? `${t.stores} / ${t.max_stores}` : t.stores}</td>
                <td className="num">{t.runners}</td>
                <td className="num">{t.orders_14d}</td>
                <td className="num">{money(t.gross_14d)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function BillingView({ theatres, canRecord, pending, execute }: { theatres?: Theatres; canRecord: boolean; pending: boolean; execute: Exec }) {
  if (!theatres) return <p className="dash-muted">Loading billing…</p>;
  const list = theatres.theatres, open = theatres.open_invoices;
  const mrr = list.filter(paying).reduce((n, t) => n + (t.monthly_paise ?? 0), 0);
  const outstanding = open.reduce((n, i) => n + i.amount, 0);
  const byPlan = new Map<string, { count: number; mrr: number }>();
  for (const t of list.filter(paying)) {
    const row = byPlan.get(t.plan ?? "") ?? { count: 0, mrr: 0 };
    byPlan.set(t.plan ?? "", { count: row.count + 1, mrr: row.mrr + (t.monthly_paise ?? 0) });
  }
  return (
    <>
      <div className="grid kpi">
        <StatTile label="Monthly recurring revenue" value={money(mrr)} icon="rupee" note={`${list.filter(paying).length} paying theatres`} />
        <StatTile label="Annual run rate" value={rupeesShort(mrr * 12)} icon="reports" note="MRR × 12" />
        <StatTile label="On free trial" value={String(list.filter((t) => t.status === "trial").length)} icon="clock" note="Not billed yet" />
        <StatTile label="Outstanding" value={money(outstanding)} icon="finance" note={`${open.length} unpaid invoice${open.length === 1 ? "" : "s"}`} />
      </div>
      <div className="grid two">
        <Card title="Unpaid invoices" subtitle="Record a payment once it reaches Cinezo's account">
          {open.length === 0 ? <Empty title="All invoices are paid" /> : (
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Theatre</th><th>Period</th><th className="num">Amount</th><th>Due</th><th /></tr></thead>
                <tbody>{open.map((i) => (
                  <tr key={i.id}>
                    <td><strong>{i.theatre}</strong><span className="cell-sub">{i.plan}</span></td>
                    <td>{dateLabel(i.period_start)}</td>
                    <td className="num">{money(i.amount)}</td>
                    <td>{dateLabel(i.due)} <span className={"pill " + (i.status === "overdue" ? "bad" : "info")}><i />{i.status === "overdue" ? "Overdue" : "Due"}</span></td>
                    <td>{canRecord && <button type="button" className="btn ghost sm" disabled={pending} onClick={() => {
                      if (!window.confirm(`Record ${money(i.amount)} from ${i.theatre} as paid?`)) return;
                      void execute(() => api(`/platform/invoices/${i.id}/paid`, "POST"), `Payment recorded for ${i.theatre}.`);
                    }}>Mark paid</button>}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title="Revenue by plan" subtitle="Paying theatres only">
          <BarList rows={[...byPlan].map(([plan, r]) => ({ label: plan, value: r.mrr, note: `${r.count} theatre${r.count === 1 ? "" : "s"}` }))} format={rupeesShort} empty="No paying theatres yet" />
        </Card>
      </div>
    </>
  );
}

const formValues = (event: FormEvent<HTMLFormElement>) => {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
};

function Onboarding({ plans, localPreview, pending, execute, go }: { plans: Plan[]; localPreview: boolean; pending: boolean; execute: Exec; go: (v: string) => void }) {
  const [invited, setInvited] = useState<{ token: string; email: string; expires?: string } | null>(null);
  return (
    <div className="grid two">
      <Card title="Theatre details" subtitle="Starts a 14-day free trial of the chosen plan.">
        <form className="form-grid" onSubmit={(e) => {
          const form = e.currentTarget, f = formValues(e);
          let created: { invite?: string; expires?: string } = {};
          setInvited(null);
          void execute(
            async () => { created = await api("/platform/theatres", "POST", { name: f.name, city: f.city, plan: f.plan, admin: { email: f.email, password: f.password || undefined } }); },
            `${f.name} is on Cinezo.`,
          ).then((ok) => {
            if (!ok) return;
            form.reset();
            // With an invite, stay here so the link can be copied; otherwise the admin can sign in already.
            if (created.invite) setInvited({ token: created.invite, email: f.email, expires: created.expires });
            else go("theatres");
          });
        }}>
          <label>Theatre name<input name="name" maxLength={100} required placeholder="e.g. Aurora Cineplex" /></label>
          <label>Area and city<input name="city" maxLength={80} required placeholder="e.g. Indiranagar, Bengaluru" /></label>
          <label>Plan<select name="plan" required defaultValue="growth">{plans.map((p) => <option key={p.id} value={p.id}>{p.name} · {money(p.monthly_paise)} / month · {p.max_stores ? `up to ${p.max_stores} stores` : "unlimited stores"}</option>)}</select></label>
          <label>Theatre admin email<input name="email" type="email" required /></label>
          {localPreview && <label>Password to create the account now (local preview only)<input name="password" type="password" minLength={12} placeholder="Leave empty to send an invite link" /></label>}
          <button type="submit" className="btn" disabled={pending}><Icon name="plus" /> Onboard theatre</button>
        </form>
        {invited && <InviteLink {...invited} />}
      </Card>
      <Card title="What happens next" subtitle="The theatre runs itself from here">
        <ul className="feed">
          <li><span className="feed-icon"><Icon name="theatre" /></span><span><strong>1 · Theatre admin accepts the invite</strong><small>Send them the link. They set a password and an authenticator app, then land on their theatre console.</small></span><span /></li>
          <li><span className="feed-icon"><Icon name="store" /></span><span><strong>2 · They add stores</strong><small>Up to the plan's limit, each with its own menu.</small></span><span /></li>
          <li><span className="feed-icon"><Icon name="team" /></span><span><strong>3 · They add runners</strong><small>Runners deliver for every store in the theatre.</small></span><span /></li>
          <li><span className="feed-icon"><Icon name="finance" /></span><span><strong>4 · Billing starts after the trial</strong><small>A flat monthly fee. No commission on food orders.</small></span><span /></li>
        </ul>
      </Card>
    </div>
  );
}

function Controls({ flags, pending, execute }: { flags?: Flag[]; pending: boolean; execute: Exec }) {
  const names: Record<string, [string, string]> = {
    checkout: ["Customer checkout", "When paused, customers can browse menus but cannot place orders."],
  };
  return (
    <Card title="Platform switches" subtitle="Pausing asks for confirmation first.">
      {!flags ? <p className="dash-muted">Loading…</p> : flags.map((f) => (
        <div className="switch-row" key={f.name}>
          <span><strong>{names[f.name]?.[0] ?? f.name} {f.enabled ? <span className="pill good"><i />On</span> : <span className="pill bad"><i />Paused</span>}</strong><small>{names[f.name]?.[1]}</small></span>
          <label><input type="checkbox" aria-label={names[f.name]?.[0] ?? f.name} checked={f.enabled} disabled={pending} onChange={(e) => {
            const enabled = e.target.checked;
            if (!enabled && !window.confirm(`Pause ${names[f.name]?.[0] ?? f.name}? This affects every theatre.`)) return;
            void execute(() => api(`/platform/flags/${f.name}`, "PATCH", { enabled }), `${names[f.name]?.[0] ?? f.name} ${enabled ? "enabled" : "paused"}.`);
          }} /></label>
        </div>
      ))}
    </Card>
  );
}
