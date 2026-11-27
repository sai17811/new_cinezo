/**
 * Theatre Reports: sales across every store for any date range, each figure compared
 * with the period just before it. Channels, payment methods, busy hours, stores, offers.
 * Also the dashboard's "Yesterday at a glance" card.
 */
import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, money } from "../shared/api";
import { Icon } from "./icons";
import { BarList, SplitBar, TrendChart, type Point } from "./charts";
import { Card, Empty, Segmented, StatTile, rupeesShort } from "./Shell";

type Totals = { orders: number; gross: number; subtotal: number; discount: number; refunds: number; refund_count: number; items: number };
type Split = { key: string; orders: number; gross: number };
export type SalesReport = {
  from: string; to: string; previous: { from: string; to: string };
  current: Totals; prior: Totals;
  daily: { day: string; orders: number; gross: number }[];
  hourly: { hour: number; orders: number; gross: number }[];
  busiest_hour: number | null;
  heatmap: { weekday: number; hour: number; orders: number }[];
  channels: Split[]; payments: Split[];
  stores: { id: string; name: string; orders: number; gross: number; discount: number; refunds: number; prev_gross: number }[];
  offers: { name: string; code: string | null; orders: number; discount: number; gross: number }[];
};

const channelNames: Record<string, string> = { seat: "Seat delivery", pickup: "Counter pickup", counter: "Counter sales (POS)" };
const paymentNames: Record<string, string> = { razorpay: "Online checkout", upi_qr: "UPI QR at counter", cash: "Cash" };
const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const dateLabel = (d: string) => new Date(d + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short" });
const rangeLabel = (from: string, to: string) => (from === to ? dateLabel(from) : `${dateLabel(from)} – ${dateLabel(to)}`);
export const hourLabel = (h: number) => `${h % 12 || 12}${h < 12 ? " am" : " pm"}`;
/** % change vs the previous period; null when there's nothing to compare with. */
export const change = (now: number, before: number) => (before ? Math.round(((now - before) / before) * 100) : null);
const avg = (t: Totals) => (t.orders ? Math.round(t.gross / t.orders) : 0);

type Period = "1" | "7" | "30" | "90" | "custom";

export default function TheatreReports({ theatreId }: { theatreId: string }) {
  const [period, setPeriod] = useState<Period>("7");
  const [from, setFrom] = useState(""), [to, setTo] = useState("");
  const custom = period === "custom";
  const query = period === "1" ? "yesterday=1" : custom ? (from && to && to >= from ? `from=${from}&to=${to}` : "") : `days=${period}`;
  const report = useQuery({
    queryKey: ["theatre-sales", theatreId, query],
    queryFn: () => api<SalesReport>(`/theatres/${theatreId}/reports/sales?${query}`),
    enabled: Boolean(query),
  });
  const r = report.data;
  return (
    <>
      <div className="report-bar">
        <Segmented label="Reporting period" value={period} onChange={setPeriod}
          options={[["1", "Yesterday"], ["7", "7 days"], ["30", "30 days"], ["90", "90 days"], ["custom", "Custom"]]} />
        {custom && <>
          <label>From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label>To <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></label>
        </>}
        {r && <a className="btn ghost sm" href={`/api/v1/theatres/${theatreId}/reports/sales.csv?${query}`}><Icon name="download" /> CSV</a>}
      </div>
      {custom && !query && <p className="dash-muted">Choose a start and end date (up to a year).</p>}
      {report.error && <p className="notice bad" role="alert">{report.error.message}</p>}
      {report.isFetching && !r && <p className="dash-muted">Loading report…</p>}
      {r && <Report r={r} />}
    </>
  );
}

function Report({ r }: { r: SalesReport }) {
  const [metric, setMetric] = useState<"gross" | "orders">("gross");
  const c = r.current, p = r.prior;
  const vs = `vs ${rangeLabel(r.previous.from, r.previous.to)}`;
  const single = r.from === r.to;
  const active = r.hourly.filter((h) => h.orders > 0);
  const points: Point[] = single
    ? r.hourly.filter((h) => active.length === 0 || (h.hour >= Math.min(...active.map((a) => a.hour)) && h.hour <= Math.max(...active.map((a) => a.hour))))
        .map((h) => ({ label: hourLabel(h.hour), full: hourLabel(h.hour), value: metric === "gross" ? h.gross : h.orders }))
    : r.daily.map((d) => ({ label: dateLabel(d.day), full: dateLabel(d.day), value: metric === "gross" ? d.gross : d.orders }));
  const keep = c.gross - c.refunds;
  if (c.orders === 0 && p.orders === 0) return <Card title={rangeLabel(r.from, r.to)}><Empty title="No sales in this period" /></Card>;
  return (
    <>
      <p className="report-range">{rangeLabel(r.from, r.to)} <span className="dash-muted">· compared with {rangeLabel(r.previous.from, r.previous.to)}</span></p>
      <div className="grid kpi">
        <StatTile label="Sales" value={rupeesShort(c.gross)} icon="rupee" delta={change(c.gross, p.gross)} note={vs} />
        <StatTile label="Orders" value={String(c.orders)} icon="bag" delta={change(c.orders, p.orders)} note={`${c.items} items sold`} />
        <StatTile label="Average order" value={money(avg(c))} icon="reports" delta={change(avg(c), avg(p))} note={vs} />
        <StatTile label="Kept after refunds" value={rupeesShort(keep)} icon="store" delta={change(keep, p.gross - p.refunds)}
          note={`Discounts ${rupeesShort(c.discount)} · Refunds ${rupeesShort(c.refunds)}`} />
      </div>
      <div className="grid two">
        <Card title={single ? "Sales by hour" : "Sales by day"} subtitle="Captured payments, IST" action={<Segmented label="Chart measure" value={metric} onChange={setMetric} options={[["gross", "Sales"], ["orders", "Orders"]]} />}>
          <TrendChart points={points} name={metric === "gross" ? "Sales" : "Orders"} format={metric === "gross" ? rupeesShort : (v) => String(Math.round(v))} />
        </Card>
        <Card title="How customers bought" subtitle="Share of orders">
          <SplitBar parts={(["seat", "pickup", "counter"] as const).map((k, i) => ({ label: channelNames[k], value: r.channels.find((x) => x.key === k)?.orders ?? 0, series: (i + 1) as 1 | 2 | 3 }))} />
          <div style={{ height: 18 }} />
          <SplitBar parts={(["razorpay", "upi_qr", "cash"] as const).map((k, i) => ({ label: paymentNames[k], value: r.payments.find((x) => x.key === k)?.orders ?? 0, series: (i + 1) as 1 | 2 | 3 }))} />
          <table className="data compact">
            <tbody>
              {[...r.channels.map((x) => [channelNames[x.key] ?? x.key, x]), ...r.payments.map((x) => [paymentNames[x.key] ?? x.key, x])].map(([label, x]) => (
                <tr key={String(label)}><td>{String(label)}</td><td className="num">{(x as Split).orders}</td><td className="num">{money((x as Split).gross)}</td></tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
      <Card title="Busy hours" subtitle={r.busiest_hour === null ? "Orders by day and hour" : `Busiest: ${hourLabel(r.busiest_hour)}–${hourLabel((r.busiest_hour + 1) % 24)} · orders by day of week and hour`}>
        <Heatmap cells={r.heatmap} />
      </Card>
      <div className="grid two">
        <Card title="Stores" subtitle={`Sales ${vs}`}>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Store</th><th className="num">Orders</th><th className="num">Sales</th><th className="num">Change</th><th className="num">Avg order</th><th className="num">Refunds</th></tr></thead>
              <tbody>{r.stores.map((s) => {
                const d = change(s.gross, s.prev_gross);
                return (
                  <tr key={s.id}>
                    <td><strong>{s.name}</strong>{s.discount > 0 && <span className="cell-sub">Discounts {money(s.discount)}</span>}</td>
                    <td className="num">{s.orders}</td>
                    <td className="num">{money(s.gross)}</td>
                    <td className="num">{d === null ? "—" : <span className={d >= 0 ? "text-good" : "text-bad"}>{d >= 0 ? "+" : ""}{d}%</span>}</td>
                    <td className="num">{s.orders ? money(Math.round(s.gross / s.orders)) : "—"}</td>
                    <td className="num">{s.refunds ? money(s.refunds) : "—"}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
        </Card>
        <Card title="Offers and refunds" subtitle="What discounts cost and what came back">
          {r.offers.length === 0 ? <Empty title="No offers used in this period" /> : (
            <BarList rows={r.offers.map((o) => ({ label: o.code ? `${o.name} · ${o.code}` : o.name, value: o.discount, note: `${o.orders} orders · ${rupeesShort(o.gross)} sales` }))} format={rupeesShort} />
          )}
          <p className="dash-muted report-note">
            {c.refund_count ? `${c.refund_count} refund${c.refund_count === 1 ? "" : "s"} totalling ${money(c.refunds)} (${c.gross ? Math.round((c.refunds / c.gross) * 100) : 0}% of sales).` : "No refunds in this period."}
            {" "}Full price before offers was {money(c.subtotal)}; offers saved customers {money(c.discount)}.
          </p>
        </Card>
      </div>
    </>
  );
}

/** Orders by weekday × hour, trimmed to the hours the theatre actually trades. */
function Heatmap({ cells }: { cells: SalesReport["heatmap"] }) {
  if (!cells.length) return <Empty title="No orders in this period" />;
  const hours = cells.map((c) => c.hour);
  const first = Math.min(...hours), last = Math.max(...hours);
  const max = Math.max(...cells.map((c) => c.orders));
  const at = (weekday: number, hour: number) => cells.find((c) => c.weekday === weekday && c.hour === hour)?.orders ?? 0;
  const span = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  return (
    <div className="table-wrap">
      <table className="heatmap" aria-label="Orders by day of week and hour">
        <thead><tr><th />{span.map((h) => <th key={h} scope="col">{hourLabel(h).replace(" ", "")}</th>)}</tr></thead>
        <tbody>{weekdays.map((name, i) => (
          <tr key={name}>
            <th scope="row">{name}</th>
            {span.map((h) => {
              const n = at(i + 1, h);
              return <td key={h} title={`${name} ${hourLabel(h)}: ${n} order${n === 1 ? "" : "s"}`} style={{ "--heat": n ? 0.15 + (0.85 * n) / max : 0 } as React.CSSProperties}>{n || ""}</td>;
            })}
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

/** Dashboard card: yesterday compared with the day before. */
export function YesterdayCard({ theatreId, onOpen }: { theatreId: string; onOpen: () => void }) {
  const report = useQuery({ queryKey: ["theatre-sales", theatreId, "yesterday=1"], queryFn: () => api<SalesReport>(`/theatres/${theatreId}/reports/sales?yesterday=1`) });
  const r = report.data;
  if (!r) return null;
  const c = r.current, p = r.prior;
  const top = [...r.stores].sort((a, b) => b.gross - a.gross)[0];
  const delta = (now: number, before: number) => {
    const d = change(now, before);
    return d === null ? null : <b className={d >= 0 ? "up" : "down"}>{d >= 0 ? "+" : ""}{d}%</b>;
  };
  return (
    <Card title={`Yesterday at a glance · ${dateLabel(r.from)}`} subtitle={`Compared with ${dateLabel(r.previous.from)}`} action={<button type="button" className="card-link" onClick={onOpen}>Full reports <Icon name="arrow" size={14} /></button>}>
      {c.orders === 0 ? <Empty title="No sales yesterday" /> : (
        <ul className="glance">
          <li><small>Sales</small><strong>{money(c.gross)}</strong>{delta(c.gross, p.gross)}</li>
          <li><small>Orders</small><strong>{c.orders}</strong>{delta(c.orders, p.orders)}</li>
          <li><small>Average order</small><strong>{money(avg(c))}</strong>{delta(avg(c), avg(p))}</li>
          <li><small>Busiest hour</small><strong>{r.busiest_hour === null ? "—" : hourLabel(r.busiest_hour)}</strong></li>
          <li><small>Top store</small><strong>{top && top.gross ? top.name : "—"}</strong>{top && top.gross ? <span className="dash-muted">{money(top.gross)}</span> : null}</li>
          <li><small>Refunds</small><strong>{c.refunds ? money(c.refunds) : "None"}</strong>{c.refund_count ? <span className="dash-muted">{c.refund_count} order{c.refund_count === 1 ? "" : "s"}</span> : null}</li>
        </ul>
      )}
    </Card>
  );
}
