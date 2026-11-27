/**
 * Store console — owner, kitchen and runner dashboards in one shell.
 * Sections are chosen by role; every action goes through the existing API.
 */
import type React from "react";
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, money } from "../shared/api";
import { useLive } from "../shared/live";
import SeatSheet from "../features/SeatSheet";
import { StoreReports } from "../features/OwnerTools";
import PosView from "./PosView";
import InventoryView from "./InventoryView";
import { InviteLink } from "./InviteLink";
import { type Paper, printOrder, printSlips, readPrintSettings, sampleOrder, savePrintSettings } from "./printSlips";
import { Icon } from "./icons";
import { BarList, Meter, SplitBar, TrendChart, type Point } from "./charts";
import { Card, DashShell, Empty, Segmented, StatTile, StatusPill, periodDelta, rupeesShort, timeAgo, useView, type NavGroup } from "./Shell";

export type Membership = { role: string; store_id: string; name: string };
type Row = {
  id: string; code: string; state: string; version: number; method: string; delivery: string;
  assigned_to: string | null; seat: string | null; created: string; total: number;
  deliver_at?: "now" | "interval"; counters?: number;
  items: { qty: number; name: string; options?: { kind: string; name: string }[] }[];
};
type Settings = { delivery: string; pickup: boolean; seat_delivery: boolean; accepting: boolean };
type Member = { id: string; email: string; role: string };
type StatementRow = { code: string; created: string; state: string; method: string; subtotal: number; discount: number; total: number; refunded: number; refunds_pending: number; net: number; payment: string };
type ItemOption = { id: string; kind: "size" | "addon"; name: string; price_delta: number; available: boolean };
type Item = { id: string; name: string; price: number; stock: number; low_stock: number; available: boolean; category?: string; description?: string; popular?: boolean; veg?: boolean; options?: ItemOption[] };
type Ticket = { id: string; code: string; reason: string; status: string };
type Report = {
  summary: { paidOrders: number; grossPaise: number; seatOrders: number; pickupOrders: number; counterOrders: number; completedOrders: number; cancelledPaidOrders: number; refundPaise: number };
  daily: { day: string; paid_orders: number; gross_paise: number }[];
  topItems: { name: string; quantity: number; itemSalesPaise: number }[];
};

const OPEN = ["HELD", "RECEIVED", "PREPARING", "READY", "OUT_FOR_DELIVERY"];
const DONE = ["DELIVERED", "COLLECTED", "CANCELLED"];
const itemsText = (o: Row) =>
  o.items?.map((i) => `${i.qty}× ${i.name}${i.options?.length ? ` (${i.options.map((x) => x.name).join(", ")})` : ""}`).join(", ") ?? "";
/** Seats are labelled "<screen> · <seat>"; held orders are released screen by screen. */
const screenOf = (seat: string | null) => seat?.split(" · ")[0] ?? "Pickup";

/** 14 IST calendar days ending today, zero-filled. */
function lastDays(n: number) {
  const out: string[] = [];
  const now = new Date(Date.now() + 5.5 * 3600000);
  for (let i = n - 1; i >= 0; i--) out.push(new Date(now.getTime() - i * 86400000).toISOString().slice(0, 10));
  return out;
}
const dayLabel = (d: string, long = false) =>
  new Date(d + "T00:00:00").toLocaleDateString("en-IN", long ? { weekday: "short", day: "numeric", month: "short" } : { day: "numeric", month: "short" });

export default function StoreConsole({ memberships, platformAccess, theatreAccess = false, onSignOut }: { memberships: Membership[]; platformAccess: boolean; theatreAccess?: boolean; onSignOut: () => void }) {
  const client = useQueryClient();
  // The theatre console links here with ?store=<id> to open one specific store.
  const [storeId, setStoreId] = useState(() => new URLSearchParams(location.search).get("store") ?? "");
  const membership = memberships.find((m) => m.store_id === storeId) ?? memberships[0];
  const id = membership.store_id, role = membership.role, owner = role === "owner";
  const base = "/stores/" + id;
  const views = owner ? ["overview", "orders", "pos", "menu", "inventory", "issues", "reports", "team", "qr", "statement"] : role === "kitchen" ? ["orders", "pos", "menu", "inventory", "issues"] : ["orders"];
  const [view, go] = useView(views[0], views);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useLive(base + "/events", "board", id);
  const board = useQuery({ queryKey: ["board", id], queryFn: () => api<Row[]>(base + "/board"), refetchInterval: 15000 });
  const report = useQuery({ queryKey: ["report14", id], queryFn: () => api<Report>(base + "/reports?days=14"), enabled: owner, refetchInterval: 60000 });
  const issues = useQuery({ queryKey: ["issues", id], queryFn: () => api<Ticket[]>(base + "/issues"), enabled: role !== "runner", refetchInterval: 20000 });
  const menu = useQuery({ queryKey: ["items", id], queryFn: () => api<Item[]>(base + "/menu"), enabled: role !== "runner" });
  const settings = useQuery({ queryKey: ["settings", id], queryFn: () => api<Settings>(base + "/settings"), enabled: owner });
  const team = useQuery({ queryKey: ["team", id], queryFn: () => api<Member[]>(base + "/team"), enabled: owner });
  const config = useQuery({ queryKey: ["config"], queryFn: () => api<{ payments: string }>("/health") });
  const localPreview = config.data?.payments === "local-fixture";
  const statement = useQuery({ queryKey: ["statement", id], queryFn: () => api<StatementRow[]>(base + "/statement"), enabled: owner && view === "statement" });

  async function run(work: () => Promise<unknown>, done?: string) {
    setMsg("");
    setBusy(true);
    try {
      await work();
      await client.invalidateQueries();
      if (done) setMsg(done);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const rows = board.data ?? [];
  const lowStock = (menu.data ?? []).filter((i) => i.available && i.stock <= i.low_stock).length;
  const open = rows.filter((o) => OPEN.includes(o.state));
  const openIssues = (issues.data ?? []).filter((t) => t.status === "open");
  const groups: NavGroup[] = [
    { title: "Overview", items: [
      ...(owner ? [{ id: "overview", label: "Dashboard", icon: "overview" as const }] : []),
      { id: "orders", label: role === "runner" ? "Deliveries" : "Live orders", icon: "orders", badge: open.length },
      ...(role !== "runner" ? [{ id: "pos", label: "Counter sales", icon: "bag" as const }] : []),
    ] },
    ...(role !== "runner" ? [{ title: "Store", items: [
      { id: "menu", label: "Menu", icon: "popcorn" as const },
      { id: "inventory", label: "Inventory", icon: "box" as const, badge: lowStock || undefined },
      { id: "issues", label: "Customer issues", icon: "issues" as const, badge: openIssues.length },
      ...(owner ? [
        { id: "team", label: "Team & fulfilment", icon: "team" as const },
        { id: "qr", label: "Seat QR codes", icon: "qr" as const },
      ] : []),
    ] }] : []),
    ...(owner ? [{ title: "Money", items: [
      { id: "reports", label: "Sales reports", icon: "reports" as const },
      { id: "statement", label: "Statement", icon: "statement" as const },
    ] }] : []),
  ];
  const titles: Record<string, [string, string]> = {
    overview: [`${greeting()}, ${membership.name}`, "Here's how your counter is doing today."],
    orders: [role === "runner" ? "Deliveries" : "Live orders", "Orders move left to right as your team works them. Updates arrive live."],
    pos: ["Counter sales", "Ring up walk-in customers. UPI goes to your theatre's Razorpay account; cash goes in the drawer."],
    menu: ["Menu", "Mark items sold out instantly, set sizes and add-ons, or add something new."],
    inventory: ["Inventory", "Stock levels, deliveries, wastage and counts. Every change is recorded."],
    issues: ["Customer issues", "Problems customers reported from their order page."],
    reports: ["Sales reports", "Captured sales, fulfilment and top sellers for any period."],
    team: ["Team & fulfilment", "Who delivers, how customers receive orders, and your runners."],
    qr: ["Seat QR codes", "Generate a QR for a seat so customers can order from it."],
    statement: ["Statement", "Every paid order: full price, discount, refunds and what the theatre keeps."],
  };
  const [title, subtitle] = titles[view];

  return (
    <DashShell
      area={owner ? "Store" : role}
      groups={groups}
      view={view}
      go={go}
      user={{ name: membership.name, role: `${role}${platformAccess ? " · admin" : ""}` }}
      onSignOut={onSignOut}
      title={title}
      subtitle={subtitle}
      toolbar={<>
        {memberships.length > 1 ? (
          <label className="store-picker"><span>Store</span>
            <select aria-label="Store" value={id} onChange={(e) => setStoreId(e.target.value)}>
              {memberships.map((m) => <option key={m.store_id} value={m.store_id}>{m.name} · {m.role}</option>)}
            </select>
          </label>
        ) : <strong className="dash-store-name"><Icon name="store" /> {membership.name}</strong>}
        {theatreAccess && <a className="btn ghost sm" href="/theatre"><Icon name="theatre" /> Theatre</a>}
        {platformAccess && <a className="btn ghost sm" href="/admin">Control center</a>}
      </>}
      actions={view === "overview" ? <>
        <a className="btn ghost" href={`/api/v1${base}/reports.csv?days=14`}><Icon name="download" /> Export CSV</a>
        <button type="button" className="btn" onClick={() => go("orders")}><Icon name="orders" /> Open live orders</button>
      </> : undefined}
    >
      <p className={"notice" + (/fail|unavail|error|denied|required|invalid/i.test(msg) ? " bad" : "")} role="status">{msg}</p>
      {view === "overview" && <Overview rows={rows} report={report.data} issues={openIssues} go={go} loading={report.isPending} />}
      {view === "orders" && <Orders rows={rows} role={role} base={base} busy={busy} run={run} team={team.data} loading={board.isPending} />}
      {view === "pos" && <PosView base={base} items={menu.data} localPreview={localPreview} />}
      {view === "menu" && <Menu items={menu.data} owner={owner} base={base} busy={busy} run={run} />}
      {view === "inventory" && <InventoryView base={base} run={run} busy={busy} />}
      {view === "issues" && <Issues tickets={issues.data} owner={owner} base={base} run={run} />}
      {view === "reports" && <StoreReports store={id} />}
      {view === "team" && <Team settings={settings.data} team={team.data} base={base} run={run} busy={busy} />}
      {view === "qr" && <SeatSheet store={id} />}
      {view === "statement" && <Statement rows={statement.data} base={base} />}
    </DashShell>
  );
}

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

/* ── Overview ─────────────────────────────────────────────── */
function Overview({ rows, report, issues, go, loading }: { rows: Row[]; report?: Report; issues: Ticket[]; go: (v: string) => void; loading: boolean }) {
  const [metric, setMetric] = useState<"sales" | "orders">("sales");
  const days = lastDays(14);
  const byDay = new Map(report?.daily.map((d) => [d.day, d]) ?? []);
  const sales = days.map((d) => byDay.get(d)?.gross_paise ?? 0);
  const orders = days.map((d) => byDay.get(d)?.paid_orders ?? 0);
  const s = report?.summary;
  const avg = s && s.paidOrders ? Math.round(s.grossPaise / s.paidOrders) : 0;
  const open = rows.filter((o) => OPEN.includes(o.state));
  const waiting = rows.filter((o) => o.state === "RECEIVED");
  const ready = rows.filter((o) => o.state === "READY");
  const points: Point[] = days.map((d, i) => ({ label: dayLabel(d), full: dayLabel(d, true), value: metric === "sales" ? sales[i] : orders[i] }));
  return (
    <>
      <div className="grid kpi">
        <StatTile label="Sales · 14 days" value={s ? rupeesShort(s.grossPaise) : "—"} icon="rupee" delta={periodDelta(sales)} note="vs previous week" spark={sales} />
        <StatTile label="Paid orders · 14 days" value={s ? String(s.paidOrders) : "—"} icon="bag" delta={periodDelta(orders)} note="vs previous week" spark={orders} />
        <StatTile label="Average order" value={s ? money(avg) : "—"} icon="reports" note={s ? `${s.seatOrders} seat · ${s.pickupOrders} pickup` : ""} />
        <StatTile label="Open right now" value={String(open.length)} icon="clock" note={`${waiting.length} new · ${ready.length} ready`} />
      </div>
      <div className="grid two">
        <Card title={metric === "sales" ? "Sales" : "Paid orders"} subtitle="Last 14 days, by day (IST)" action={<Segmented label="Chart measure" value={metric} onChange={setMetric} options={[["sales", "Sales"], ["orders", "Orders"]]} />}>
          {loading ? <p className="dash-muted">Loading…</p> : <TrendChart points={points} name={metric === "sales" ? "Sales" : "Paid orders"} format={metric === "sales" ? rupeesShort : (v) => String(Math.round(v))} />}
        </Card>
        <Card title="How orders are fulfilled" subtitle="Paid orders, last 14 days">
          {s ? <>
            <SplitBar parts={[{ label: "Seat delivery", value: s.seatOrders, series: 1 }, { label: "Counter pickup", value: s.pickupOrders, series: 2 }, { label: "Counter sales", value: s.counterOrders, series: 3 }]} />
            <div style={{ height: 20 }} />
            <Meter label="Completed" value={s.completedOrders} total={s.paidOrders} />
            <Meter label="Cancelled after payment" value={s.cancelledPaidOrders} total={s.paidOrders} tone="warn" />
          </> : <p className="dash-muted">Loading…</p>}
        </Card>
      </div>
      <div className="grid half">
        <Card title="Top sellers" subtitle="Units sold, last 14 days">
          <BarList rows={(report?.topItems ?? []).slice(0, 6).map((t) => ({ label: t.name, value: t.quantity, note: rupeesShort(t.itemSalesPaise) }))} format={(v) => `${v} sold`} />
        </Card>
        <Card title="Needs attention" subtitle="What your team should do next" action={<button type="button" className="card-link" onClick={() => go("orders")}>Live orders <Icon name="arrow" size={14} /></button>}>
          {waiting.length + ready.length + issues.length === 0 ? <Empty title="All caught up">New orders and customer issues will show here.</Empty> : (
            <ul className="feed">
              {waiting.slice(0, 3).map((o) => <li key={o.id}><span className="feed-icon info"><Icon name="bell" /></span><span><strong>New order {o.code.slice(0, 6)} · {o.seat ?? "pickup"}</strong><small>{itemsText(o)}</small></span><time>{timeAgo(o.created)}</time></li>)}
              {ready.slice(0, 3).map((o) => <li key={o.id}><span className="feed-icon"><Icon name={o.method === "pickup" ? "bag" : "seat"} /></span><span><strong>Ready {o.method === "pickup" ? "for collection" : "to deliver"} · {o.seat ?? ""}</strong><small>{itemsText(o)}</small></span><time>{timeAgo(o.created)}</time></li>)}
              {issues.slice(0, 3).map((t) => <li key={t.id}><span className="feed-icon bad"><Icon name="issues" /></span><span><strong>Issue on order {t.code.slice(0, 6)}</strong><small>{t.reason}</small></span><button type="button" className="card-link" onClick={() => go("issues")}>Resolve</button></li>)}
            </ul>
          )}
        </Card>
      </div>
      <Card title="Recent orders" subtitle="Latest paid orders at this counter" action={<button type="button" className="card-link" onClick={() => go("orders")}>View all <Icon name="arrow" size={14} /></button>}>
        <OrdersTable rows={rows.slice(0, 8)} />
      </Card>
    </>
  );
}

function OrdersTable({ rows, refund }: { rows: Row[]; refund?: (o: Row) => React.ReactNode }) {
  if (!rows.length) return <Empty title="No orders yet">Paid orders will appear here automatically.</Empty>;
  return (
    <div className="table-wrap">
      <table className="data">
        <thead><tr><th>Order</th><th>Seat</th><th>Items</th><th className="num">Total</th><th>Status</th><th>Placed</th>{refund && <th />}</tr></thead>
        <tbody>
          {rows.map((o) => (
            <tr key={o.id}>
              <td><span className="code">{o.code}</span><span className="cell-sub">{o.method === "pickup" ? "Counter pickup" : "Seat delivery"}</span></td>
              <td>{o.seat ?? "—"}</td>
              <td><span className="cell-sub" style={{ color: "var(--tx)", marginTop: 0 }}>{itemsText(o)}</span></td>
              <td className="num">{o.total ? money(o.total) : "—"}</td>
              <td><StatusPill state={o.state} /></td>
              <td>{timeAgo(o.created)}</td>
              {refund && <td>{refund(o)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ── Live orders (kanban) ─────────────────────────────────── */
type Run = (work: () => Promise<unknown>, done?: string) => Promise<void>;
function Orders({ rows, role, base, busy, run, team, loading }: { rows: Row[]; role: string; base: string; busy: boolean; run: Run; team?: Member[]; loading: boolean }) {
  const owner = role === "owner";
  const lanes: [string, string][] = [["RECEIVED", "New"], ["PREPARING", "Preparing"], ["READY", "Ready"], ["OUT_FOR_DELIVERY", "Out for delivery"]];
  const finished = rows.filter((o) => DONE.includes(o.state));
  const held = rows.filter((o) => o.state === "HELD");
  const screens = [...new Set(held.map((o) => screenOf(o.seat)))].sort();
  return (
    <>
      {role !== "runner" && <PrintBar run={run} busy={busy} />}
      {role !== "runner" && held.length > 0 && (
        <Card title={`For the interval (${held.length})`} subtitle="Paid orders the customer wants at the interval. Send a screen's orders to the kitchen when its interval starts.">
          <div className="interval-screens">
            {screens.map((screen) => {
              const list = held.filter((o) => screenOf(o.seat) === screen);
              return (
                <section key={screen} className="interval-screen">
                  <div className="interval-head">
                    <strong>{screen}</strong>
                    <button type="button" className="btn sm" disabled={busy} onClick={() => run(() => api(`${base}/interval`, "POST", { screen }), `${list.length} ${screen} order${list.length === 1 ? "" : "s"} sent to the kitchen.`)}>
                      Interval started · send {list.length}
                    </button>
                  </div>
                  {list.map((o) => <OrderTicket key={o.id} o={o} role={role} base={base} busy={busy} run={run} team={team} />)}
                </section>
              );
            })}
          </div>
        </Card>
      )}
      <div className="kanban">
        {lanes.map(([state, label]) => {
          const list = rows.filter((o) => o.state === state);
          return (
            <div key={state} className="lane">
              <div className="lane-head"><span>{label}</span><b>{list.length}</b></div>
              {loading && <p className="lane-empty">Loading…</p>}
              {!loading && list.length === 0 && <p className="lane-empty">No orders here</p>}
              {list.map((o) => <OrderTicket key={o.id} o={o} role={role} base={base} busy={busy} run={run} team={team} />)}
            </div>
          );
        })}
      </div>
      {role !== "runner" && (
        <Card title="Completed & cancelled" subtitle={`${finished.length} recent orders${owner ? " · refunds available on completed orders" : ""}`}>
          <OrdersTable rows={finished.slice(0, 30)} refund={owner ? (o) => o.state === "CANCELLED" ? null : <RefundForm o={o} base={base} busy={busy} run={run} /> : undefined} />
        </Card>
      )}
    </>
  );
}

/** This screen's printer settings: print two slips on accept, and the paper the printer takes. */
function PrintBar({ run, busy }: { run: Run; busy: boolean }) {
  const [settings, setSettings] = useState(readPrintSettings);
  const change = (next: Partial<typeof settings>) => {
    const merged = { ...settings, ...next };
    savePrintSettings(merged);
    setSettings(merged);
  };
  return (
    <div className="print-bar">
      <label className="print-toggle">
        <input type="checkbox" checked={settings.onAccept} onChange={(e) => change({ onAccept: e.target.checked })} />
        <span><strong>Print on accept</strong><small>Kitchen ticket and customer copy</small></span>
      </label>
      <Segmented<Paper> label="Paper" value={settings.paper} onChange={(paper) => change({ paper })} options={[["roll80", "80 mm bill printer"], ["roll58", "58 mm"], ["a4", "A4 (testing)"]]} />
      <button type="button" className="btn ghost sm" disabled={busy} onClick={() => run(() => printSlips(sampleOrder, settings.paper), "Test slips sent to the printer.")}>
        Print a test
      </button>
    </div>
  );
}

function OrderTicket({ o, role, base, busy, run, team }: { o: Row; role: string; base: string; busy: boolean; run: Run; team?: Member[] }) {
  const owner = role === "owner";
  const operator = role !== "runner";
  const act = (action: string, extra = {}) =>
    run(() => api(`${base}/orders/${o.id}/actions`, "POST", { action, version: o.version, ...extra }));
  /** Print both slips; a printing problem never undoes the accept. */
  const print = async () => {
    try {
      await printOrder(base, o.id, readPrintSettings().paper);
    } catch (e) {
      throw Error(`The order is accepted, but the slips didn't print (${(e as Error).message}). Use Print slips to try again.`);
    }
  };
  const accept = () => {
    const { onAccept } = readPrintSettings();
    return run(async () => {
      await api(`${base}/orders/${o.id}/actions`, "POST", { action: "accept", version: o.version });
      if (onAccept) await print();
    }, onAccept ? `Order ${o.code.slice(0, 6)} accepted. Kitchen ticket and customer copy sent to the printer.` : undefined);
  };
  return (
    <article className="ticket">
      <div className="ticket-head">
        <span className="ticket-seat"><Icon name={o.method === "seat" ? "seat" : "bag"} size={16} />{o.method === "counter" ? "Counter sale" : o.method === "pickup" ? "Counter pickup" : o.seat ?? "Seat after assignment"}</span>
        <span className="code">{o.code.slice(0, 8)}</span>
      </div>
      <p className="ticket-items">{itemsText(o)}</p>
      {(o.counters ?? 1) > 1 && <p className="ticket-note">Same customer ordered from {(o.counters ?? 1) - 1} other counter{o.counters === 2 ? "" : "s"}</p>}
      <div className="ticket-foot"><span><Icon name="clock" size={13} /> {timeAgo(o.created)}</span><strong>{o.total ? money(o.total) : ""}</strong></div>
      <div className="ticket-actions">
        {operator && o.state === "HELD" && <button type="button" className="btn sm ghost" disabled={busy} onClick={() => act("release")}>Send now</button>}
        {operator && o.state === "RECEIVED" && <button type="button" className="btn sm" disabled={busy} onClick={accept}>Accept</button>}
        {operator && o.state === "PREPARING" && <button type="button" className="btn sm" disabled={busy} onClick={() => act("ready")}>Ready</button>}
        {operator && o.method !== "counter" && ["PREPARING", "READY", "OUT_FOR_DELIVERY"].includes(o.state) && (
          <button type="button" className="btn sm ghost" disabled={busy} onClick={() => run(print, "Slips sent to the printer.")}>Print slips</button>
        )}
        {operator && ["HELD", "RECEIVED", "PREPARING"].includes(o.state) && <button type="button" className="btn sm danger" disabled={busy} onClick={() => act("reject")}>Reject and refund</button>}
        {o.state === "READY" && o.method === "pickup" && operator && (
          <form onSubmit={(e) => { e.preventDefault(); void act("collect", { code: new FormData(e.currentTarget).get("code") }); }}>
            <input name="code" aria-label="Collection code" placeholder="Collection code" required />
            <button type="submit" className="btn sm" disabled={busy}>Confirm collection</button>
          </form>
        )}
        {o.state === "READY" && o.method === "counter" && operator && <button type="button" className="btn sm" disabled={busy} onClick={() => act("collect")}>Hand over</button>}
        {o.state === "READY" && o.method === "seat" && <>
          {role === "runner" && !o.assigned_to && o.delivery === "claim" && <button type="button" className="btn sm" disabled={busy} onClick={() => act("claim")}>Claim</button>}
          {owner && o.delivery !== "staff" && (
            <select aria-label="Assign runner" value={o.assigned_to ?? ""} onChange={(e) => act("assign", { runner: e.target.value })}>
              <option value="">Assign a runner…</option>
              {team?.filter((m) => m.role === "runner").map((m) => <option key={m.id} value={m.id}>{m.email}</option>)}
            </select>
          )}
          {(o.assigned_to || o.delivery === "staff") && <button type="button" className="btn sm" disabled={busy} onClick={() => act("dispatch")}>Pick up for delivery</button>}
        </>}
        {o.state === "OUT_FOR_DELIVERY" && <button type="button" className="btn sm" disabled={busy} onClick={() => act("deliver")}>Mark delivered</button>}
      </div>
    </article>
  );
}

function RefundForm({ o, base, busy, run }: { o: Row; base: string; busy: boolean; run: Run }) {
  return (
    <details className="refund">
      <summary>Refund</summary>
      <form onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget, values = new FormData(form);
        const key = form.dataset.requestKey ?? crypto.randomUUID();
        form.dataset.requestKey = key;
        void run(async () => {
          await api(`${base}/orders/${o.id}/refunds`, "POST", { amount: Math.round(Number(values.get("amount")) * 100), reason: values.get("reason"), key });
          form.reset();
          delete form.dataset.requestKey;
        }, "Refund requested.");
      }}>
        <label>Amount (₹)<input name="amount" type="number" min=".01" step=".01" max={o.total / 100} required /></label>
        <label>Reason<input name="reason" required /></label>
        <button type="submit" className="btn sm" disabled={busy}>Refund</button>
      </form>
    </details>
  );
}

/* ── Menu & stock ─────────────────────────────────────────── */
function Menu({ items, owner, base, busy, run }: { items?: Item[]; owner: boolean; base: string; busy: boolean; run: Run }) {
  const [filter, setFilter] = useState<"all" | "live" | "out">("all");
  const list = useMemo(() => (items ?? []).filter((i) => filter === "all" || (filter === "live" ? i.available && i.stock > 0 : !i.available || i.stock === 0)), [items, filter]);
  const live = (items ?? []).filter((i) => i.available && i.stock > 0).length;
  const low = (items ?? []).filter((i) => i.available && i.stock > 0 && i.stock <= i.low_stock).length;
  return (
    <>
      <div className="grid kpi">
        <StatTile label="Menu items" value={String(items?.length ?? "—")} icon="popcorn" />
        <StatTile label="On sale now" value={String(live)} icon="check" />
        <StatTile label="Sold out / hidden" value={String((items?.length ?? 0) - live)} icon="close" />
        <StatTile label="Low stock" value={String(low)} icon="issues" note="At or below each item's reorder level" />
      </div>
      <Card title="Items" subtitle="Customers only see items that are on sale and in stock." action={<Segmented label="Filter items" value={filter} onChange={setFilter} options={[["all", "All"], ["live", "On sale"], ["out", "Sold out"]]} />}>
        {list.length === 0 ? <Empty title="Nothing here">Try another filter.</Empty> : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Item</th><th className="num">Price</th><th className="num">Stock</th><th>Sizes & add-ons</th><th>Status</th><th /></tr></thead>
              <tbody>{list.map((i) => (
                <tr key={i.id}>
                  <td><strong>{i.name}</strong>{i.popular && <span className="pill accent" style={{ marginLeft: 8 }}>Popular</span>}<span className="cell-sub">{[i.category, i.veg === false ? "Non-veg" : "Veg", i.description].filter(Boolean).join(" · ")}</span></td>
                  <td className="num">{money(i.price)}</td>
                  <td className="num">{i.stock}</td>
                  <td><ItemOptions item={i} owner={owner} base={base} busy={busy} run={run} /></td>
                  <td>{i.available && i.stock > 0 ? <span className="pill good"><i />On sale</span> : <span className="pill muted"><i />{i.available ? "Out of stock" : "Sold out"}</span>}</td>
                  <td className="num"><button type="button" className="btn ghost sm" disabled={busy} onClick={() => run(() => api(`${base}/menu/${i.id}`, "PATCH", { available: !i.available }))}>{i.available ? "Mark sold out" : "Put on sale"}</button></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Card>
      {owner && (
        <Card title="Add a menu item" subtitle="New items go on sale immediately.">
          <form className="form-grid" onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget, f = new FormData(form);
            void run(async () => {
              await api(`${base}/menu`, "POST", { name: f.get("name"), price: Math.round(Number(f.get("price")) * 100), stock: Number(f.get("stock")), category: f.get("category"), description: f.get("description") || undefined, veg: f.get("veg") !== "no", popular: f.get("popular") === "on" });
              form.reset();
            }, "Item added to the menu.");
          }}>
            <label>Item name<input name="name" required maxLength={80} placeholder="e.g. Peri-peri fries" /></label>
            <label>Category<select name="category" defaultValue="Snacks">{["Popcorn", "Beverages", "Snacks", "Combos", "Dessert"].map((c) => <option key={c}>{c}</option>)}</select></label>
            <label>Description<input name="description" maxLength={160} placeholder="Shown under the name on the menu" /></label>
            <label>Diet<select name="veg" defaultValue="yes"><option value="yes">Veg</option><option value="no">Non-veg</option></select></label>
            <label style={{ display: "flex", alignItems: "center", gap: 8 }}><input type="checkbox" name="popular" /> Mark as popular</label>
            <label>Price (₹)<input type="number" min=".01" step=".01" name="price" required /></label>
            <label>Opening stock<input type="number" min="0" name="stock" required /></label>
            <button type="submit" className="btn" disabled={busy}><Icon name="plus" /> Add item</button>
          </form>
        </Card>
      )}
    </>
  );
}

/** Sizes (the customer picks one; the first is the default) and add-ons, priced as a change to the item. */
function ItemOptions({ item, owner, base, busy, run }: { item: Item; owner: boolean; base: string; busy: boolean; run: Run }) {
  const options = item.options ?? [];
  const delta = (p: number) => (p === 0 ? "same price" : `${p > 0 ? "+" : "−"}${money(Math.abs(p))}`);
  const summary = options.length ? options.map((o) => o.name).join(", ") : "None";
  if (!owner) return <span className="cell-sub" style={{ marginTop: 0 }}>{summary}</span>;
  return (
    <details className="options-editor">
      <summary>{summary}</summary>
      {options.length > 0 && (
        <ul>
          {options.map((o) => (
            <li key={o.id}>
              <span><small>{o.kind === "size" ? "Size" : "Add-on"}</small> {o.name} <small>{delta(o.price_delta)}</small></span>
              <button type="button" className="btn ghost sm" disabled={busy} onClick={() => run(() => api(`${base}/menu/${item.id}/options/${o.id}`, "DELETE"), `${o.name} removed.`)}>Remove</button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget, f = new FormData(form);
        void run(async () => {
          await api(`${base}/menu/${item.id}/options`, "POST", { kind: f.get("kind"), name: f.get("name"), price_delta: Math.round(Number(f.get("delta")) * 100) });
          form.reset();
        }, "Option added.");
      }}>
        <select name="kind" aria-label="Option type" defaultValue="addon"><option value="size">Size</option><option value="addon">Add-on</option></select>
        <input name="name" aria-label="Option name" required maxLength={40} placeholder="e.g. Large" />
        <input name="delta" aria-label="Price change in rupees" type="number" step=".01" defaultValue="0" title="Price change (₹). Use a minus for a smaller size." />
        <button type="submit" className="btn sm" disabled={busy}>Add</button>
      </form>
    </details>
  );
}

/* ── Customer issues ──────────────────────────────────────── */
function Issues({ tickets, owner, base, run }: { tickets?: Ticket[]; owner: boolean; base: string; run: Run }) {
  const open = (tickets ?? []).filter((t) => t.status === "open");
  const closed = (tickets ?? []).filter((t) => t.status !== "open");
  return (
    <div className="grid two">
      <Card title={`Open issues (${open.length})`} subtitle="Resolve each one with a short note for the record.">
        {open.length === 0 ? <Empty title="No open issues">Customer reports will appear here.</Empty> : (
          <ul className="feed">
            {open.map((t) => (
              <li key={t.id} style={{ gridTemplateColumns: "36px 1fr" }}>
                <span className="feed-icon bad"><Icon name="issues" /></span>
                <span style={{ display: "grid", gap: 8 }}>
                  <span><strong>Order {t.code}</strong><small>{t.reason}</small></span>
                  {owner && (
                    <form className="form-row" onSubmit={(e) => { e.preventDefault(); const resolution = new FormData(e.currentTarget).get("resolution"); void run(() => api(`${base}/issues/${t.id}/resolve`, "POST", { resolution }), "Issue resolved."); }}>
                      <label>Resolution<input name="resolution" required placeholder="e.g. Replaced the drink at the seat" /></label>
                      <button type="submit" className="btn sm">Resolve</button>
                    </form>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Resolved" subtitle={`${closed.length} closed`}>
        {closed.length === 0 ? <p className="dash-muted">Nothing resolved yet.</p> : (
          <ul className="feed">{closed.map((t) => <li key={t.id}><span className="feed-icon"><Icon name="check" /></span><span><strong>Order {t.code}</strong><small>{t.reason}</small></span><span className="pill good"><i />Resolved</span></li>)}</ul>
        )}
      </Card>
    </div>
  );
}

/* ── Team & fulfilment ────────────────────────────────────── */
function Team({ settings, team, base, run, busy }: { settings?: Settings; team?: Member[]; base: string; run: Run; busy: boolean }) {
  const [link, setLink] = useState<{ token: string; email: string; expires: string } | null>(null);
  const configure = (changes: Partial<Settings>) => run(() => api(`${base}/settings`, "PATCH", { ...settings, ...changes }), "Settings saved.");
  const runners = team?.filter((m) => m.role === "runner") ?? [];
  const toggles: [keyof Settings, string, string][] = [
    ["accepting", "Accepting orders", "Turn off to pause new orders at this counter."],
    ["seat_delivery", "Seat delivery", "Customers can have orders brought to their seat."],
    ["pickup", "Counter pickup", "Customers can collect at the counter with a code."],
  ];
  return (
    <div className="grid half">
      <Card title="Fulfilment" subtitle="How orders reach customers">
        {settings ? <>
          {toggles.map(([k, label, hint]) => (
            <div className="switch-row" key={k}>
              <span><strong>{label}</strong><small>{hint}</small></span>
              <label><input type="checkbox" aria-label={label} checked={Boolean(settings[k])} disabled={busy} onChange={(e) => configure({ [k]: e.target.checked })} /></label>
            </div>
          ))}
          <div className="switch-row">
            <span><strong>Who delivers to seats</strong><small>Store staff, an assigned runner, or runners claim orders.</small></span>
            <select aria-label="Seat delivery team" style={{ width: "auto" }} value={settings.delivery} onChange={(e) => configure({ delivery: e.target.value })}>
              <option value="staff">Store staff</option>
              <option value="assigned">Assigned runner</option>
              <option value="claim">Runners claim</option>
            </select>
          </div>
        </> : <p className="dash-muted">Loading…</p>}
      </Card>
      <div className="grid" style={{ alignContent: "start" }}>
        <Card title={`Runners (${runners.length})`} subtitle="People who deliver to seats">
          {runners.length === 0 ? <Empty title="No runners yet">Invite one below.</Empty> : (
            <ul className="feed">{team?.filter((m) => m.role !== "owner").map((m) => (
              <li key={m.id}>
                <span className="avatar" aria-hidden="true">{m.email[0].toUpperCase()}</span>
                <span><strong>{m.email}</strong><small style={{ textTransform: "capitalize" }}>{m.role}</small></span>
                {m.role === "runner" && <button type="button" className="btn ghost sm" disabled={busy} onClick={() => run(() => api(`${base}/runners/${m.id}`, "DELETE"), "Runner disabled.")}>Disable</button>}
              </li>
            ))}</ul>
          )}
        </Card>
        <Card title="Invite a runner" subtitle="They'll get a private link to set a password.">
          <form className="form-row" onSubmit={(e) => {
            e.preventDefault();
            const email = new FormData(e.currentTarget).get("email");
            void run(async () => {
              const r = await api<{ invite: string; expires: string }>(`${base}/invites`, "POST", { email });
              setLink({ token: r.invite, email: String(email), expires: r.expires });
            });
          }}>
            <label>Runner email<input type="email" name="email" required /></label>
            <button type="submit" className="btn">Create invite</button>
          </form>
          {link && <InviteLink {...link} />}
        </Card>
      </div>
    </div>
  );
}

/* ── Statement ────────────────────────────────────────────── */
function Statement({ rows, base }: { rows?: StatementRow[]; base: string }) {
  const sum = (pick: (r: StatementRow) => number) => rows?.reduce((n, r) => n + pick(r), 0) ?? 0;
  const paid = sum((r) => r.total), discount = sum((r) => r.discount), refunded = sum((r) => r.refunded);
  const pending = rows?.filter((r) => r.refunds_pending > 0).length ?? 0;
  return (
    <>
      <div className="grid kpi">
        <StatTile label="Customers paid" value={rows ? money(paid) : "—"} icon="rupee" note={rows ? `${rows.length} paid orders` : undefined} />
        <StatTile label="Offer discounts" value={rows ? money(discount) : "—"} icon="offer" note="Already taken off the price" />
        <StatTile label="Refunded" value={rows ? money(refunded) : "—"} icon="finance" note={pending ? `${pending} refund${pending === 1 ? "" : "s"} in progress` : "None in progress"} />
        <StatTile label="Kept by the theatre" value={rows ? money(paid - refunded) : "—"} icon="store" note="Before Razorpay's own charges" />
      </div>
      <Card title="Order statement" subtitle="Payments go straight to your theatre's Razorpay account. Cinezo takes no commission." action={<a className="btn ghost sm" href={`/api/v1${base}/statement.csv`}><Icon name="download" /> CSV</a>}>
        {!rows ? <p className="dash-muted">Loading…</p> : rows.length === 0 ? <Empty title="No paid orders yet" /> : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Order</th><th className="num">Full price</th><th className="num">Discount</th><th className="num">Paid</th><th className="num">Refunded</th><th className="num">Kept</th><th>Order status</th><th>Razorpay payment</th></tr></thead>
              <tbody>{rows.map((r) => (
                <tr key={r.code}>
                  <td><span className="code">{r.code}</span><span className="cell-sub">{timeAgo(r.created)}</span></td>
                  <td className="num">{money(r.subtotal)}</td>
                  <td className="num">{r.discount ? `−${money(r.discount)}` : "—"}</td>
                  <td className="num">{money(r.total)}</td>
                  <td className="num">{r.refunded ? <>{money(r.refunded)}{r.refunds_pending > 0 && <span className="cell-sub">In progress</span>}</> : "—"}</td>
                  <td className="num">{money(r.net)}</td>
                  <td><StatusPill state={r.state} /></td>
                  <td className="code" style={{ color: "var(--mu)" }}>{r.payment}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
