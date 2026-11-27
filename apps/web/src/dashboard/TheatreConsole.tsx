/**
 * Theatre console — for a theatre's own admin. The theatre runs itself on Cinezo:
 * it adds stores (up to its plan's limit) and theatre-wide runners, sees sales
 * across every store, and checks its Cinezo subscription. No Cinezo approval steps.
 */
import React, { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, money } from "../shared/api";
import Chrome from "../shared/chrome";
import { Icon } from "./icons";
import { BarList, Meter, TrendChart, type Point } from "./charts";
import TheatreReports, { YesterdayCard } from "./TheatreReports";
import { InviteLink } from "./InviteLink";
import { Card, DashShell, Empty, Segmented, StatTile, periodDelta, rupeesShort, timeAgo, useView, type NavGroup } from "./Shell";

export type TheatreRole = { theatre_id: string; name: string; city: string; role: "admin" | "runner" };
type Plan = { id: string; name: string; monthly_paise: number; max_stores: number | null };
type Overview = {
  theatre: { id: string; name: string; city: string; plan_id: string | null; plan: string | null; status: string | null; period_start: string; period_end: string; monthly_paise: number; max_stores: number | null };
  stores: { id: string; name: string; accepting: boolean; pickup: boolean; seat_delivery: boolean; delivery: string; orders_today: number; gross_today: number; gross_14d: number; open: number; items: number; low_stock: number; managers: string | null }[];
  runners: { id: string; email: string; created: string; active: number; delivered_today: number }[];
  invoices: { id: string; plan: string; amount: number; period_start: string; period_end: string; due: string; status: string; paid_at: string | null }[];
  daily: { day: string; orders: number; gross: number }[];
  plans: Plan[];
  payments: Payments;
};
type Payments =
  | { connected: false }
  | { connected: true; provider: string; key: string; mode: "test" | "live"; verified_at: string | null; updated: string; last_webhook: string | null; checked: boolean };
type RefundRow = { id: string; code: string; store: string; amount: number; status: "due" | "processing" | "held" | "settled"; reason: string; provider_ref: string | null; bank_ref: string | null; created: string };

type Exec = (action: () => Promise<unknown>, success: string) => Promise<boolean>;

const dayLabel = (d: string, long = false) =>
  new Date(d + "T00:00:00").toLocaleDateString("en-IN", long ? { weekday: "short", day: "numeric", month: "short" } : { day: "numeric", month: "short" });
const dateLabel = (d: string) => new Date(d + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
const daysUntil = (d: string) => Math.ceil((Date.parse(d + "T00:00:00") - Date.now()) / 86400000);
const deliveryNames: Record<string, string> = { staff: "Store staff deliver", assigned: "Manager assigns runner", claim: "Runners claim orders" };
export const subscriptionTone: Record<string, [string, string]> = {
  active: ["good", "Active"], trial: ["info", "Free trial"], past_due: ["warn", "Payment overdue"], cancelled: ["bad", "Cancelled"],
};
export function SubscriptionPill({ status }: { status: string | null }) {
  const [tone, label] = subscriptionTone[status ?? ""] ?? ["muted", "No plan"];
  return <span className={"pill " + tone}><i aria-hidden="true" />{label}</span>;
}
const formValues = (event: FormEvent<HTMLFormElement>) => {
  event.preventDefault();
  return Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
};

export default function TheatreConsole({ theatres, onSignOut }: { theatres: TheatreRole[]; onSignOut: () => void }) {
  const qc = useQueryClient();
  const admin = theatres.filter((t) => t.role === "admin");
  const [theatreId, setTheatreId] = useState(admin[0]?.theatre_id ?? "");
  const views = ["overview", "reports", "stores", "runners", "payments", "offers", "subscription"];
  const [view, go] = useView("overview", views);
  const data = useQuery({ queryKey: ["theatre", theatreId], queryFn: () => api<Overview>(`/theatres/${theatreId}`), enabled: Boolean(theatreId), refetchInterval: 30000 });
  const config = useQuery({ queryKey: ["config"], queryFn: () => api<{ payments: string }>("/health") });
  const localPreview = config.data?.payments === "local-fixture";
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

  if (!admin.length)
    return <Chrome><div className="workspace-page"><div className="workspace-signin"><h1>Theatre admin access required</h1><a className="workspace-link" href="/staff">Go to staff sign in</a></div></div></Chrome>;

  const o = data.data;
  const t = o?.theatre;
  const refunds = useQuery({ queryKey: ["refunds", theatreId], queryFn: () => api<RefundRow[]>(`/theatres/${theatreId}/refunds`), enabled: Boolean(theatreId), refetchInterval: 30000 });
  const refundsHeld = refunds.data?.filter((r) => r.status === "held").length ?? 0;
  const groups: NavGroup[] = [
    { title: "Theatre", items: [
      { id: "overview", label: "Dashboard", icon: "overview" },
      { id: "reports", label: "Reports", icon: "reports" },
      { id: "stores", label: "Stores", icon: "store", badge: o?.stores.length || undefined },
      { id: "runners", label: "People", icon: "team", badge: o?.runners.length || undefined },
      { id: "payments", label: "Payments", icon: "finance", badge: o && !o.payments.connected ? 1 : refundsHeld || undefined },
    ] },
    { title: "Grow", items: [{ id: "offers", label: "Offers", icon: "offer" }] },
    { title: "Cinezo", items: [{ id: "subscription", label: "Plan & billing", icon: "finance", badge: o?.invoices.filter((i) => i.status !== "paid" && i.status !== "void").length || undefined }] },
  ];
  const titles: Record<string, [string, string]> = {
    overview: [t?.name ?? "Theatre", t ? `${t.city} · every store at a glance` : "Loading…"],
    reports: ["Reports", "Sales across every store for any period, compared with the period before."],
    stores: ["Stores", "Add counters and kiosks, and see how each one is doing today."],
    runners: ["People", "Invite runners, store managers and kitchen staff. Runners deliver for every store."],
    payments: ["Payments", "Customers pay your theatre directly through your own Razorpay account. Cinezo never holds your money."],
    offers: ["Offers", "Discounts you run yourself. Customers always get the single best offer they qualify for."],
    subscription: ["Plan & billing", "Your Cinezo plan, store allowance and invoices."],
  };
  const [title, subtitle] = titles[view];
  const storeCount = o?.stores.length ?? 0;
  const atLimit = Boolean(t?.max_stores && storeCount >= t.max_stores);

  return (
    <DashShell
      area="Theatre"
      groups={groups}
      view={view}
      go={go}
      user={{ name: t?.name ?? admin[0].name, role: "theatre admin" }}
      onSignOut={onSignOut}
      title={title}
      subtitle={subtitle}
      toolbar={<>
        {admin.length > 1 ? (
          <label className="store-picker"><span>Theatre</span>
            <select aria-label="Theatre" value={theatreId} onChange={(e) => setTheatreId(e.target.value)}>
              {admin.map((a) => <option key={a.theatre_id} value={a.theatre_id}>{a.name}</option>)}
            </select>
          </label>
        ) : <strong className="dash-store-name"><Icon name="theatre" /> {admin[0].name}</strong>}
        <a className="btn ghost sm" href="/owner"><Icon name="store" /> Store consoles</a>
      </>}
      actions={view === "overview" ? <button type="button" className="btn" onClick={() => go("stores")}><Icon name="plus" /> Add store</button> : undefined}
    >
      <p className={"notice" + (/unavailable|required|already|includes|choose|no cinezo|not active|invalid|failed|too many/i.test(notice) ? " bad" : "")} role="status">{notice || data.error?.message || ""}</p>
      {t && <SubscriptionBanner theatre={t} go={go} />}
      {!o ? <p className="dash-muted">Loading theatre…</p> : <>
        {view === "overview" && <><SetupChecklist data={o} go={go} />{o.stores.length > 0 && <><YesterdayCard theatreId={theatreId} onOpen={() => go("reports")} /><OverviewView data={o} go={go} /></>}</>}
        {view === "reports" && <TheatreReports theatreId={theatreId} />}
        {view === "payments" && <PaymentsView payments={o.payments} pending={pending} execute={execute} theatreId={theatreId} />}
        {view === "stores" && <StoresView data={o} atLimit={atLimit} localPreview={localPreview} pending={pending} execute={execute} theatreId={theatreId} go={go} />}
        {view === "runners" && <RunnersView data={o} localPreview={localPreview} pending={pending} execute={execute} theatreId={theatreId} />}
        {view === "offers" && <OffersView stores={o.stores} pending={pending} execute={execute} theatreId={theatreId} />}
        {view === "subscription" && <SubscriptionView data={o} />}
      </>}
    </DashShell>
  );
}

/** What a theatre still has to do before customers can order. Hidden once everything is done. */
function SetupChecklist({ data, go }: { data: Overview; go: (v: string) => void }) {
  const steps: [boolean, string, string, React.ReactNode][] = [
    [data.payments.connected, "Connect your Razorpay account", "Customers pay your theatre directly.", <button key="p" type="button" className="card-link" onClick={() => go("payments")}>Connect <Icon name="arrow" size={14} /></button>],
    [data.stores.length > 0, "Add your first store", "A counter, bar or kiosk.", <button key="s" type="button" className="card-link" onClick={() => go("stores")}>Add store <Icon name="arrow" size={14} /></button>],
    [data.stores.some((s) => s.items > 0), "Add menu items", "In each store's console, under Menu & stock.", <a key="m" className="card-link" href="/owner">Open store <Icon name="arrow" size={14} /></a>],
    [data.stores.some((s) => s.accepting), "Turn ordering on", "In the store console, under Team & fulfilment.", <a key="o" className="card-link" href="/owner">Open store <Icon name="arrow" size={14} /></a>],
    [data.runners.length > 0, "Add runners", "They deliver to seats for every store.", <button key="r" type="button" className="card-link" onClick={() => go("runners")}>Add runners <Icon name="arrow" size={14} /></button>],
  ];
  const done = steps.filter(([ok]) => ok).length;
  if (done === steps.length) return null;
  return (
    <Card title="Get your theatre ready" subtitle={`${done} of ${steps.length} done. Customers can order once payments, a store with a menu and ordering are set up.`}>
      <ul className="feed">
        {steps.map(([ok, title, note, action]) => (
          <li key={title}>
            <span className={"feed-icon" + (ok ? " good" : "")}><Icon name={ok ? "check" : "clock"} /></span>
            <span><strong>{title}</strong><small>{note}</small></span>
            {ok ? <span className="pill good"><i />Done</span> : action}
          </li>
        ))}
      </ul>
    </Card>
  );
}

const webhookEvents = ["payment.captured", "order.paid", "refund.processed", "refund.failed", "payment.dispute.created", "payment.dispute.won", "payment.dispute.lost"];
const refundTone: Record<RefundRow["status"], [string, string]> = {
  due: ["info", "Queued"], processing: ["info", "With Razorpay"], held: ["bad", "Needs attention"], settled: ["good", "Refunded"],
};

function PaymentsView({ payments, pending, execute, theatreId }: { payments: Payments; pending: boolean; execute: Exec; theatreId: string }) {
  const refunds = useQuery({ queryKey: ["refunds", theatreId], queryFn: () => api<RefundRow[]>(`/theatres/${theatreId}/refunds`) });
  const [editing, setEditing] = useState(false);
  const [copied, setCopied] = useState(false);
  const webhookUrl = `${location.origin}/api/v1/webhooks/razorpay/${theatreId}`;
  const showForm = !payments.connected || editing;
  const rows = refunds.data ?? [];
  return (
    <>
      <div className="grid two">
        <Card title="Razorpay account" subtitle={payments.connected ? "Connected. Payments and refunds use this account." : "Not connected. Customers can't order online yet."}>
          {payments.connected ? (
            <>
              <ul className="feed">
                <li><span className="feed-icon good"><Icon name="check" /></span><span><strong>Key ID</strong><small className="code">{payments.key}</small></span><span className={"pill " + (payments.mode === "test" ? "info" : "good")}><i />{payments.mode === "test" ? "Test mode" : "Live"}</span></li>
                <li><span className="feed-icon"><Icon name="verify" /></span><span><strong>{payments.verified_at ? "Checked with Razorpay" : "Not checked"}</strong><small>{payments.verified_at ? timeAgo(payments.verified_at) : payments.checked ? "Save the keys again to re-check them." : "The local preview can't reach Razorpay, so keys aren't checked here."}</small></span><span /></li>
                <li><span className="feed-icon"><Icon name="bell" /></span><span><strong>Last webhook from Razorpay</strong><small>{payments.last_webhook ? timeAgo(payments.last_webhook) : "None yet. Set up the webhook below so payments confirm even if a customer closes the page."}</small></span><span /></li>
              </ul>
              <div className="form-row">
                <button type="button" className="btn ghost sm" onClick={() => setEditing((v) => !v)}>{editing ? "Keep current keys" : "Replace keys"}</button>
                <button type="button" className="btn ghost sm" disabled={pending} onClick={() => {
                  if (!window.confirm("Disconnect Razorpay? Customers won't be able to order online until you connect again. Refunds for earlier orders also need this account.")) return;
                  void execute(() => api(`/theatres/${theatreId}/payments`, "DELETE"), "Razorpay disconnected. Online ordering is off.");
                }}>Disconnect</button>
              </div>
            </>
          ) : <Empty title="Connect Razorpay to start taking orders">Use the keys from your own Razorpay account. Money goes straight to your bank; Cinezo takes no commission.</Empty>}
          {showForm && (
            <form className="form-grid" onSubmit={(e) => {
              const form = e.currentTarget, f = formValues(e);
              void execute(
                () => api(`/theatres/${theatreId}/payments`, "PUT", { key_id: f.key_id, key_secret: f.key_secret, webhook_secret: f.webhook_secret }),
                "Razorpay connected. Customers can now pay your theatre directly.",
              ).then((ok) => { if (ok) { form.reset(); setEditing(false); } });
            }}>
              <label>Key ID<input name="key_id" required autoComplete="off" spellCheck={false} placeholder="rzp_test_…" /></label>
              <label>Key Secret<input name="key_secret" type="password" required autoComplete="new-password" /></label>
              <label>Webhook secret<input name="webhook_secret" type="password" required minLength={8} autoComplete="new-password" placeholder="The secret you set on the webhook" /></label>
              <button type="submit" className="btn" disabled={pending}><Icon name="verify" /> {payments.connected ? "Save new keys" : "Connect Razorpay"}</button>
            </form>
          )}
        </Card>
        <Card title="Set up in Razorpay" subtitle="Two things in your Razorpay Dashboard, under Account & Settings">
          <ol className="setup-steps">
            <li><strong>API keys</strong><small>Generate test keys and copy the Key ID and Key Secret into the form. Cinezo stores the secret encrypted and never shows it again. Live keys can be used once Cinezo's live payments are certified.</small></li>
            <li>
              <strong>Webhooks → Add new webhook</strong>
              <small>Use this URL, choose your own secret (enter the same one here), and turn on these events:</small>
              <div className="copy-field">
                <code>{webhookUrl}</code>
                <button type="button" className="btn ghost sm" onClick={() => { void navigator.clipboard?.writeText(webhookUrl).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }); }}>{copied ? "Copied" : "Copy"}</button>
              </div>
              <small className="code">{webhookEvents.join(" · ")}</small>
            </li>
          </ol>
        </Card>
      </div>
      <Card title="Refunds" subtitle="Paid back from your Razorpay account. Retry any that need attention, or record a refund you made yourself.">
        {refunds.isPending ? <p className="dash-muted">Loading refunds…</p> : rows.length === 0 ? <Empty title="No refunds yet" /> : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Order</th><th>Store</th><th className="num">Amount</th><th>Reason</th><th>Status</th><th /></tr></thead>
              <tbody>{rows.map((r) => {
                const [tone, label] = refundTone[r.status] ?? ["muted", r.status];
                return (
                  <tr key={r.id}>
                    <td><span className="code">{r.code}</span><span className="cell-sub">{timeAgo(r.created)}</span></td>
                    <td>{r.store}</td>
                    <td className="num">{money(r.amount)}</td>
                    <td>{r.reason}</td>
                    <td><span className={"pill " + tone}><i />{label}</span>{(r.bank_ref ?? r.provider_ref) && <span className="cell-sub code">{r.bank_ref ?? r.provider_ref}</span>}</td>
                    <td>{r.status === "held" && <>
                      <button type="button" className="btn ghost sm" disabled={pending} onClick={() => void execute(() => api(`/theatres/${theatreId}/refunds/${r.id}`, "POST", { action: "retry" }), `Refund for ${r.code} sent to Razorpay again.`)}>Retry</button>{" "}
                      <button type="button" className="btn ghost sm" disabled={pending} onClick={() => {
                        const reference = window.prompt(`Refunded ${money(r.amount)} for ${r.code} another way? Enter its reference (e.g. Razorpay refund ID or UPI reference).`)?.trim();
                        if (reference) void execute(() => api(`/theatres/${theatreId}/refunds/${r.id}`, "POST", { action: "refunded_elsewhere", reference }), `Refund for ${r.code} recorded.`);
                      }}>Mark refunded</button>
                    </>}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

function SubscriptionBanner({ theatre, go }: { theatre: Overview["theatre"]; go: (v: string) => void }) {
  if (theatre.status === "trial") {
    const left = daysUntil(theatre.period_end);
    return <p className="notice">Free trial of the {theatre.plan} plan · {left > 0 ? `${left} day${left === 1 ? "" : "s"} left` : "ends today"}. <button type="button" className="card-link" onClick={() => go("subscription")}>See plan</button></p>;
  }
  if (theatre.status === "past_due")
    return <p className="notice bad">Your Cinezo invoice is overdue. Ordering keeps running, but please settle it to avoid interruption. <button type="button" className="card-link" onClick={() => go("subscription")}>View invoices</button></p>;
  if (theatre.status === "cancelled")
    return <p className="notice bad">This theatre's Cinezo subscription is cancelled, so customers can't place orders. Contact Cinezo to restart it.</p>;
  return null;
}

function OverviewView({ data, go }: { data: Overview; go: (v: string) => void }) {
  const [metric, setMetric] = useState<"gross" | "orders">("gross");
  const gross = data.daily.map((d) => d.gross), orders = data.daily.map((d) => d.orders);
  const today = data.stores.reduce((n, s) => n + s.gross_today, 0), todayOrders = data.stores.reduce((n, s) => n + s.orders_today, 0);
  const open = data.stores.reduce((n, s) => n + s.open, 0), live = data.stores.filter((s) => s.accepting).length;
  const busyRunners = data.runners.filter((r) => r.active > 0).length;
  const points: Point[] = data.daily.map((d) => ({ label: dayLabel(d.day), full: dayLabel(d.day, true), value: metric === "gross" ? d.gross : d.orders }));
  return (
    <>
      <div className="grid kpi">
        <StatTile label="Sales today" value={rupeesShort(today)} icon="rupee" note={`${todayOrders} paid order${todayOrders === 1 ? "" : "s"}`} spark={gross} />
        <StatTile label="Sales · 14 days" value={rupeesShort(gross.reduce((a, b) => a + b, 0))} icon="reports" delta={periodDelta(gross)} note="vs previous week" />
        <StatTile label="Open orders now" value={String(open)} icon="clock" note={`${busyRunners} of ${data.runners.length} runners on a delivery`} />
        <StatTile label="Stores taking orders" value={`${live} / ${data.stores.length}`} icon="store" note={data.theatre.max_stores ? `${data.theatre.plan} plan allows ${data.theatre.max_stores}` : `${data.theatre.plan ?? "No"} plan · unlimited stores`} />
      </div>
      <div className="grid two">
        <Card title={metric === "gross" ? "Sales" : "Paid orders"} subtitle="All stores, last 14 days (IST)" action={<Segmented label="Chart measure" value={metric} onChange={setMetric} options={[["gross", "Sales"], ["orders", "Orders"]]} />}>
          <TrendChart points={points} name={metric === "gross" ? "Sales" : "Paid orders"} format={metric === "gross" ? rupeesShort : (v) => String(Math.round(v))} />
        </Card>
        <Card title="Sales by store" subtitle="Last 14 days" action={<button type="button" className="card-link" onClick={() => go("stores")}>All stores <Icon name="arrow" size={14} /></button>}>
          <BarList rows={[...data.stores].sort((a, b) => b.gross_14d - a.gross_14d).map((s) => ({ label: s.name, value: s.gross_14d, note: `${s.open} open now${s.low_stock ? ` · ${s.low_stock} low on stock` : ""}` }))} format={rupeesShort} empty="No stores yet" />
        </Card>
      </div>
    </>
  );
}

function StoresView({ data, atLimit, localPreview, pending, execute, theatreId, go }: {
  data: Overview; atLimit: boolean; localPreview: boolean; pending: boolean; execute: Exec; theatreId: string; go: (v: string) => void;
}) {
  const { theatre, stores } = data;
  const [withManager, setWithManager] = useState(false);
  const [invited, setInvited] = useState<{ token: string; email: string; expires?: string } | null>(null);
  return (
    <>
      <div className="grid two">
        <Card title="Add a store" subtitle="It appears on your seat menus as soon as you turn ordering on.">
          {theatre.max_stores && <Meter label={`${stores.length} of ${theatre.max_stores} stores on the ${theatre.plan} plan`} value={stores.length} total={theatre.max_stores} tone={atLimit ? "warn" : "accent"} />}
          {atLimit ? (
            <Empty title="Store limit reached">Your {theatre.plan} plan includes {theatre.max_stores} stores. <button type="button" className="card-link" onClick={() => go("subscription")}>Compare plans</button></Empty>
          ) : (
            <form className="form-grid" onSubmit={(e) => {
              const form = e.currentTarget, f = formValues(e);
              const manager = withManager ? { email: f.manager_email, password: f.manager_password || undefined } : undefined;
              let created: { invite?: string; expires?: string } = {};
              setInvited(null);
              void execute(
                async () => { created = await api(`/theatres/${theatreId}/stores`, "POST", { name: f.name, pickup: f.pickup === "on", seat_delivery: f.seat_delivery === "on", manager }); },
                `${f.name} added. Open its store console to add the menu, then turn ordering on.`,
              ).then((ok) => {
                if (!ok) return;
                if (created.invite && manager) setInvited({ token: created.invite, email: manager.email, expires: created.expires });
                form.reset();
              });
            }}>
              <label>Store name<input name="name" maxLength={100} required placeholder="e.g. Snack Bar · Level 2" /></label>
              <label className="check-row"><input type="checkbox" name="seat_delivery" defaultChecked /> Deliver to seats</label>
              <label className="check-row"><input type="checkbox" name="pickup" defaultChecked /> Counter pickup</label>
              <label className="check-row"><input type="checkbox" checked={withManager} onChange={(e) => setWithManager(e.target.checked)} /> Give this store its own manager</label>
              {withManager && <>
                <label>Manager email<input name="manager_email" type="email" required /></label>
                {localPreview && <label>Password to create the account now (local preview only)<input name="manager_password" type="password" minLength={12} placeholder="Leave empty to send an invite link" /></label>}
              </>}
              <button type="submit" className="btn" disabled={pending}><Icon name="plus" /> Add store</button>
            </form>
          )}
          {invited && <InviteLink {...invited} />}
        </Card>
        <Card title="How stores work" subtitle="You manage every store; managers are optional">
          <ul className="feed">
            <li><span className="feed-icon"><Icon name="store" /></span><span><strong>New stores start paused</strong><small>Add the menu in the store console, then switch ordering on in Team & fulfilment.</small></span><span /></li>
            <li><span className="feed-icon"><Icon name="team" /></span><span><strong>Runners are shared</strong><small>Your theatre's runners deliver for every store.</small></span><span /></li>
            <li><span className="feed-icon"><Icon name="rupee" /></span><span><strong>No commission</strong><small>Your plan is a flat monthly fee. Cinezo takes nothing from food orders.</small></span><span /></li>
          </ul>
        </Card>
      </div>
      <Card title={`${stores.length} store${stores.length === 1 ? "" : "s"}`} subtitle="Today's figures update every 30 seconds">
        {stores.length === 0 ? <Empty title="No stores yet">Add your first counter above.</Empty> : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Store</th><th>Fulfilment</th><th className="num">Menu items</th><th className="num">Low stock</th><th className="num">Orders today</th><th className="num">Sales today</th><th className="num">Open now</th><th>Ordering</th><th /></tr></thead>
              <tbody>{stores.map((s) => (
                <tr key={s.id}>
                  <td><strong>{s.name}</strong><span className="cell-sub">{s.managers ?? "Managed by theatre admin"}</span></td>
                  <td>{[s.seat_delivery && "Seat", s.pickup && "Pickup"].filter(Boolean).join(" + ")}<span className="cell-sub">{s.seat_delivery ? deliveryNames[s.delivery] : ""}</span></td>
                  <td className="num">{s.items || <span className="pill warn"><i />None</span>}</td>
                  <td className="num">{s.low_stock ? <span className="pill warn"><i />{s.low_stock}</span> : "0"}</td>
                  <td className="num">{s.orders_today}</td>
                  <td className="num">{money(s.gross_today)}</td>
                  <td className="num">{s.open}</td>
                  <td>{s.accepting ? <span className="pill good"><i />Taking orders</span> : <span className="pill muted"><i />Paused</span>}</td>
                  <td><a className="card-link" href={`/owner?store=${s.id}`}>Open <Icon name="arrow" size={14} /></a></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

type InviteRow = { id: string; email: string; role: string; role_name: string; store: string | null; created: string; expires: string; status: "pending" | "accepted" | "cancelled" | "expired" };
const inviteTone: Record<InviteRow["status"], string> = { pending: "info", accepted: "good", cancelled: "muted", expired: "warn" };

function RunnersView({ data, localPreview, pending, execute, theatreId }: { data: Overview; localPreview: boolean; pending: boolean; execute: Exec; theatreId: string }) {
  const invites = useQuery({ queryKey: ["invites", theatreId], queryFn: () => api<InviteRow[]>(`/theatres/${theatreId}/invites`) });
  const [invited, setInvited] = useState<{ token: string; email: string; expires?: string } | null>(null);
  const [role, setRole] = useState<"runner" | "manager" | "kitchen">("runner");
  const send = (path: string, body: Record<string, unknown>, email: string, done: string, form: HTMLFormElement) => {
    let r: { invite?: string; expires?: string } = {};
    setInvited(null);
    void execute(async () => { r = await api(path, "POST", body); }, done).then((ok) => {
      if (!ok) return;
      if (r.invite) setInvited({ token: r.invite, email, expires: r.expires });
      form.reset();
    });
  };
  return (
    <>
      <div className="grid two">
        <Card title={`${data.runners.length} runner${data.runners.length === 1 ? "" : "s"}`} subtitle="Deliveries in progress and completed today">
          {data.runners.length === 0 ? <Empty title="No runners yet">Invite one to deliver orders to seats.</Empty> : (
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Runner</th><th className="num">On delivery</th><th className="num">Delivered today</th><th /></tr></thead>
                <tbody>{data.runners.map((r) => (
                  <tr key={r.id}>
                    <td><strong>{r.email}</strong><span className="cell-sub">Added {timeAgo(r.created)}</span></td>
                    <td className="num">{r.active ? <span className="pill accent"><i />{r.active}</span> : "0"}</td>
                    <td className="num">{r.delivered_today}</td>
                    <td><button type="button" className="btn ghost sm" disabled={pending} onClick={() => {
                      if (!window.confirm(`Remove ${r.email}? Ready orders go back to the queue; orders they are carrying are flagged for the store to check.`)) return;
                      void execute(() => api(`/theatres/${theatreId}/runners/${r.id}`, "DELETE"), `${r.email} removed.`);
                    }}>Remove</button></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title="Invite someone" subtitle="They get a one-time link to set a password. Managers also set up an authenticator app.">
          <form className="form-grid" onSubmit={(e) => {
            const form = e.currentTarget, f = formValues(e);
            if (role === "runner")
              send(`/theatres/${theatreId}/runners`, { email: f.email, password: f.password || undefined }, f.email,
                f.password ? `${f.email} can now deliver for every store.` : `Invite created for ${f.email}.`, form);
            else send(`/theatres/${theatreId}/invites`, { email: f.email, role, store: f.store }, f.email, `Invite created for ${f.email}.`, form);
          }}>
            <label>Email<input name="email" type="email" required /></label>
            <label>Role
              <select value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
                <option value="runner">Runner (every store)</option>
                <option value="manager">Store manager</option>
                <option value="kitchen">Kitchen staff</option>
              </select>
            </label>
            {role !== "runner" && <label>Store<select name="store" required defaultValue=""><option value="" disabled>Choose…</option>{data.stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
            {localPreview && role === "runner" && <label>Password to create the account now (local preview only)<input name="password" type="password" minLength={12} placeholder="Leave empty to send an invite link" /></label>}
            <button type="submit" className="btn" disabled={pending}><Icon name="plus" /> {role === "runner" ? "Add runner" : "Create invite"}</button>
          </form>
          {invited && <InviteLink {...invited} />}
        </Card>
      </div>
      <Card title="Invites" subtitle="Links work once and expire after 7 days. Inviting the same person again replaces their old link.">
        {!invites.data?.length ? <Empty title="No invites yet" /> : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Person</th><th>Role</th><th>Status</th><th>Sent</th><th /></tr></thead>
              <tbody>{invites.data.map((i) => (
                <tr key={i.id}>
                  <td><strong>{i.email}</strong></td>
                  <td>{i.role_name}{i.store && <span className="cell-sub">{i.store}</span>}</td>
                  <td><span className={"pill " + inviteTone[i.status]}><i />{i.status[0].toUpperCase() + i.status.slice(1)}</span></td>
                  <td>{timeAgo(i.created)}</td>
                  <td>{i.status === "pending" && <button type="button" className="btn ghost sm" disabled={pending} onClick={() => void execute(() => api(`/theatres/${theatreId}/invites/${i.id}`, "DELETE"), `Invite for ${i.email} cancelled.`)}>Cancel</button>}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

type OfferRow = {
  id: string; name: string; code: string | null; kind: "percent" | "flat"; value: number; store_id: string | null; store: string | null;
  starts: string; ends: string | null; usage_limit: number | null; status: "live" | "scheduled" | "paused" | "ended";
  used: number; orders: number; discount_given: number; sales: number; text: string;
};
const offerTone: Record<OfferRow["status"], [string, string]> = {
  live: ["good", "Live"], scheduled: ["info", "Scheduled"], paused: ["warn", "Paused"], ended: ["muted", "Ended"],
};
const paise = (rupees: string) => Math.round(Number(rupees) * 100);
const isoOrNull = (local: string) => (local ? new Date(local).toISOString() : null);

function OffersView({ stores, pending, execute, theatreId }: { stores: Overview["stores"]; pending: boolean; execute: Exec; theatreId: string }) {
  const offers = useQuery({ queryKey: ["offers", theatreId], queryFn: () => api<OfferRow[]>(`/theatres/${theatreId}/offers`) });
  const [kind, setKind] = useState<"percent" | "flat">("percent");
  const [withCode, setWithCode] = useState(false);
  const rows = offers.data ?? [];
  const live = rows.filter((r) => r.status === "live");
  const given = rows.reduce((n, r) => n + r.discount_given, 0), sales = rows.reduce((n, r) => n + r.sales, 0);
  const orders = rows.reduce((n, r) => n + r.orders, 0);
  const act = (r: OfferRow, action: "pause" | "resume" | "end", done: string) =>
    void execute(() => api(`/theatres/${theatreId}/offers/${r.id}`, "PATCH", { action }), done);
  return (
    <>
      <div className="grid kpi">
        <StatTile label="Live offers" value={String(live.length)} icon="offer" note={`${live.filter((r) => !r.code).length} automatic · ${live.filter((r) => r.code).length} with a code`} />
        <StatTile label="Orders with an offer" value={String(orders)} icon="bag" note="Paid orders, all time" />
        <StatTile label="Discount given" value={rupeesShort(given)} icon="rupee" note={sales ? `${Math.round((given / (sales + given)) * 100)}% of full price` : "Nothing yet"} />
        <StatTile label="Sales with offers" value={rupeesShort(sales)} icon="reports" note="What customers paid" />
      </div>
      <div className="grid two">
        <Card title="Create an offer" subtitle="Goes live straight away, or at the start time you set.">
          <form className="form-grid" onSubmit={(e) => {
            const form = e.currentTarget, f = formValues(e);
            void execute(() => api(`/theatres/${theatreId}/offers`, "POST", {
              name: f.name,
              code: withCode ? f.code : undefined,
              kind,
              value: kind === "percent" ? Number(f.value) : paise(f.value),
              max_discount: kind === "percent" && f.max_discount ? paise(f.max_discount) : null,
              min_order: f.min_order ? paise(f.min_order) : 0,
              store_id: f.store_id || null,
              starts: isoOrNull(f.starts),
              ends: isoOrNull(f.ends),
              usage_limit: f.usage_limit ? Number(f.usage_limit) : null,
            }), `${f.name} created.`).then((ok) => { if (ok) { form.reset(); setWithCode(false); } });
          }}>
            <label>Offer name<input name="name" maxLength={80} required placeholder="e.g. Interval saver" /></label>
            <label>Discount
              <select value={kind} onChange={(e) => setKind(e.target.value as "percent" | "flat")}>
                <option value="percent">Percentage off</option>
                <option value="flat">Fixed amount off</option>
              </select>
            </label>
            <label>{kind === "percent" ? "Percent off (1–90)" : "Amount off (₹)"}<input name="value" type="number" required min={1} max={kind === "percent" ? 90 : 100000} step={kind === "percent" ? 1 : 0.01} /></label>
            {kind === "percent" && <label>Maximum discount (₹, optional)<input name="max_discount" type="number" min={1} step={0.01} /></label>}
            <label>Minimum order (₹, optional)<input name="min_order" type="number" min={0} step={0.01} /></label>
            <label>Applies at<select name="store_id" defaultValue=""><option value="">Every store</option>{stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
            <label className="check-row"><input type="checkbox" checked={withCode} onChange={(e) => setWithCode(e.target.checked)} /> Only with a promo code</label>
            {withCode
              ? <label>Promo code<input name="code" required pattern="[A-Za-z0-9]{3,20}" maxLength={20} placeholder="e.g. POPCORN15" className="code-input" /></label>
              : <p className="dash-muted">Applies automatically and appears on the seat menu.</p>}
            <label>Starts (optional)<input name="starts" type="datetime-local" /></label>
            <label>Ends (optional)<input name="ends" type="datetime-local" /></label>
            <label>Total uses (optional)<input name="usage_limit" type="number" min={1} placeholder="Unlimited" /></label>
            <button type="submit" className="btn" disabled={pending}><Icon name="plus" /> Create offer</button>
          </form>
        </Card>
        <Card title="How offers work" subtitle="You decide; Cinezo doesn't need to approve anything">
          <ul className="feed">
            <li><span className="feed-icon"><Icon name="offer" /></span><span><strong>One offer per order</strong><small>Customers get whichever qualifying offer saves them the most.</small></span><span /></li>
            <li><span className="feed-icon"><Icon name="bell" /></span><span><strong>Automatic offers are advertised</strong><small>They show on the seat menu. Code offers stay private until shared.</small></span><span /></li>
            <li><span className="feed-icon"><Icon name="rupee" /></span><span><strong>GST on the discounted price</strong><small>Receipts show the full price, the discount and tax on what was paid.</small></span><span /></li>
            <li><span className="feed-icon"><Icon name="clock" /></span><span><strong>Limits release on cancellation</strong><small>Unpaid or cancelled orders give their use back.</small></span><span /></li>
          </ul>
        </Card>
      </div>
      <Card title={`${rows.length} offer${rows.length === 1 ? "" : "s"}`} subtitle="Newest first">
        {offers.isPending ? <p className="dash-muted">Loading offers…</p> : rows.length === 0 ? <Empty title="No offers yet">Create one above.</Empty> : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Offer</th><th>Where</th><th>Status</th><th className="num">Used</th><th className="num">Discount given</th><th className="num">Sales</th><th /></tr></thead>
              <tbody>{rows.map((r) => {
                const [tone, label] = offerTone[r.status];
                return (
                  <tr key={r.id}>
                    <td><strong>{r.name}</strong>{r.code && <> <span className="code">{r.code}</span></>}<span className="cell-sub">{r.text}{r.ends ? ` · until ${new Date(r.ends).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}` : ""}</span></td>
                    <td>{r.store ?? "Every store"}<span className="cell-sub">{r.code ? "Promo code" : "Automatic"}</span></td>
                    <td><span className={"pill " + tone}><i />{label}</span></td>
                    <td className="num">{r.used}{r.usage_limit ? ` / ${r.usage_limit}` : ""}</td>
                    <td className="num">{money(r.discount_given)}</td>
                    <td className="num">{money(r.sales)}</td>
                    <td>
                      {r.status === "live" || r.status === "scheduled" ? <>
                        <button type="button" className="btn ghost sm" disabled={pending} onClick={() => act(r, "pause", `${r.name} paused.`)}>Pause</button>{" "}
                        <button type="button" className="btn ghost sm" disabled={pending} onClick={() => window.confirm(`End ${r.name} now? It can't be restarted.`) && act(r, "end", `${r.name} ended.`)}>End</button>
                      </> : r.status === "paused" ? (
                        <button type="button" className="btn ghost sm" disabled={pending} onClick={() => act(r, "resume", `${r.name} is live again.`)}>Resume</button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}

function SubscriptionView({ data }: { data: Overview }) {
  const t = data.theatre;
  const invoiceTone: Record<string, string> = { paid: "good", due: "info", overdue: "bad", void: "muted" };
  return (
    <>
      <div className="grid kpi">
        <StatTile label="Plan" value={t.plan ?? "None"} icon="finance" note={t.plan ? `${money(t.monthly_paise)} / month` : "Contact Cinezo"} />
        <StatTile label="Status" value={subscriptionTone[t.status ?? ""]?.[1] ?? "No plan"} icon="verify" note={t.status === "trial" ? `Trial ends ${dateLabel(t.period_end)}` : t.period_end ? `Renews ${dateLabel(t.period_end)}` : ""} />
        <StatTile label="Stores" value={t.max_stores ? `${data.stores.length} / ${t.max_stores}` : String(data.stores.length)} icon="store" note={t.max_stores ? "used of your allowance" : "Unlimited on this plan"} />
        <StatTile label="Outstanding" value={money(data.invoices.filter((i) => i.status === "due" || i.status === "overdue").reduce((n, i) => n + i.amount, 0))} icon="rupee" note="Unpaid Cinezo invoices" />
      </div>
      <div className="grid two">
        <Card title="Invoices" subtitle="Monthly Cinezo subscription">
          {data.invoices.length === 0 ? <Empty title="No invoices yet">{t.status === "trial" ? "Your first invoice is issued when the trial ends." : ""}</Empty> : (
            <div className="table-wrap">
              <table className="data">
                <thead><tr><th>Period</th><th>Plan</th><th className="num">Amount</th><th>Due</th><th>Status</th></tr></thead>
                <tbody>{data.invoices.map((i) => (
                  <tr key={i.id}>
                    <td>{dateLabel(i.period_start)} – {dateLabel(i.period_end)}</td>
                    <td>{i.plan}</td>
                    <td className="num">{money(i.amount)}</td>
                    <td>{dateLabel(i.due)}</td>
                    <td><span className={"pill " + (invoiceTone[i.status] ?? "muted")}><i />{i.status[0].toUpperCase() + i.status.slice(1)}</span></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title="Plans" subtitle="To change plan, contact Cinezo. Every plan includes seat ordering and all dashboards.">
          <ul className="feed">{data.plans.map((p) => (
            <li key={p.id}>
              <span className="feed-icon"><Icon name={p.id === t.plan_id ? "check" : "store"} /></span>
              <span><strong>{p.name}{p.id === t.plan_id ? " · your plan" : ""}</strong><small>{p.max_stores ? `Up to ${p.max_stores} stores` : "Unlimited stores"}</small></span>
              <span>{money(p.monthly_paise)}<small> / month</small></span>
            </li>
          ))}</ul>
        </Card>
      </div>
    </>
  );
}
