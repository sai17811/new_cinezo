/**
 * Store inventory: stock levels with days of cover, deliveries, wastage, stock counts and
 * the full stock history. Kitchen staff see quantities; managers also see cost, value and margin.
 */
import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, money } from "../shared/api";
import { Icon } from "./icons";
import { Card, Empty, Segmented, StatTile, timeAgo } from "./Shell";

type StockItem = {
  id: string; name: string; category: string; available: boolean; stock: number; low_stock: number; status: "ok" | "low" | "out";
  sold_7d: number; days_left: number | null; wasted_30d: number; unit_cost?: number | null; value?: number | null; margin?: number | null;
};
type Overview = {
  items: StockItem[]; costs: boolean;
  summary: { items: number; low: number; out: number; wasted_units_30d: number; stock_value?: number; wasted_value_30d?: number; uncosted?: number;
    last_count: { counted_at: string; items_counted: number; variance_units: number; variance_value?: number; counted_by: string } | null };
};
type Movement = { id: number; kind: string; change: number; balance: number; unit_cost?: number | null; reason: string | null; created: string; item: string; actor: string | null; order_code: string | null; invoice: string | null };
type Delivery = { id: string; supplier: string; invoice: string | null; note: string | null; total_cost?: number | null; received_at: string; received_by: string | null; lines: { item: string; qty: number; unit_cost?: number | null }[] };
type CountResult = { lines: { item: string; name: string; expected: number; counted: number; difference: number }[]; variance_units: number; variance_value?: number };
type Run = (work: () => Promise<unknown>, done?: string) => Promise<void>;
type Tab = "stock" | "receive" | "waste" | "count" | "history";

const kindNames: Record<string, [string, string]> = {
  opening: ["Opening", "muted"], sale: ["Sale", "info"], cancel: ["Returned", "muted"], delivery: ["Delivery", "good"],
  wastage: ["Wastage", "bad"], count: ["Count", "warn"], adjustment: ["Adjustment", "warn"],
};
const wasteReasons: [string, string][] = [["expired", "Expired"], ["damaged", "Damaged"], ["spilled", "Spilled or dropped"], ["quality", "Quality issue"], ["staff", "Staff meal"], ["other", "Other"]];
const statusPill = (s: StockItem["status"]) =>
  s === "out" ? <span className="pill bad"><i />Out</span> : s === "low" ? <span className="pill warn"><i />Low</span> : <span className="pill good"><i />OK</span>;
const toPaise = (rupees: string) => Math.round(Number(rupees) * 100);

export default function InventoryView({ base, run, busy }: { base: string; run: Run; busy: boolean }) {
  const [tab, setTab] = useState<Tab>("stock");
  const [historyItem, setHistoryItem] = useState("");
  const overview = useQuery({ queryKey: ["inventory", base], queryFn: () => api<Overview>(`${base}/inventory`), refetchInterval: 30000 });
  const o = overview.data;
  if (!o) return <p className="dash-muted">Loading stock…</p>;
  const s = o.summary;
  const openHistory = (id: string) => { setHistoryItem(id); setTab("history"); };
  return (
    <>
      <div className="grid kpi">
        {o.costs
          ? <StatTile label="Stock value" value={money(s.stock_value ?? 0)} icon="rupee" note={s.uncosted ? `${s.uncosted} item${s.uncosted === 1 ? "" : "s"} without a cost yet` : "At average cost"} />
          : <StatTile label="Items tracked" value={String(s.items)} icon="popcorn" note="Menu items in this store" />}
        <StatTile label="Low stock" value={String(s.low)} icon="issues" note="At or below the reorder level" />
        <StatTile label="Out of stock" value={String(s.out)} icon="close" note="Hidden from customers" />
        <StatTile label="Wastage · 30 days" value={o.costs ? money(s.wasted_value_30d ?? 0) : `${s.wasted_units_30d} units`} icon="finance"
          note={s.last_count ? `Last count ${timeAgo(s.last_count.counted_at)}` : "No stock count yet"} />
      </div>
      <div className="inventory-tabs">
        <Segmented label="Inventory section" value={tab} onChange={(v) => { setTab(v); if (v !== "history") setHistoryItem(""); }}
          options={[["stock", "Stock levels"], ["receive", "Receive delivery"], ["waste", "Record wastage"], ["count", "Stock count"], ["history", "History"]]} />
      </div>
      {tab === "stock" && <StockLevels data={o} base={base} run={run} onHistory={openHistory} />}
      {tab === "receive" && <ReceiveDelivery data={o} base={base} run={run} busy={busy} />}
      {tab === "waste" && <RecordWastage data={o} base={base} run={run} busy={busy} />}
      {tab === "count" && <StockCount data={o} base={base} run={run} busy={busy} />}
      {tab === "history" && <History data={o} base={base} item={historyItem} setItem={setHistoryItem} />}
    </>
  );
}

function StockLevels({ data, base, run, onHistory }: { data: Overview; base: string; run: Run; onHistory: (id: string) => void }) {
  const [filter, setFilter] = useState<"all" | "attention">("all");
  const rows = data.items.filter((i) => filter === "all" || i.status !== "ok");
  return (
    <Card title="Stock levels" subtitle="Days left are based on the last 7 days of sales." action={<Segmented label="Filter" value={filter} onChange={setFilter} options={[["all", "All"], ["attention", "Needs attention"]]} />}>
      {rows.length === 0 ? <Empty title={filter === "all" ? "No menu items yet" : "Nothing needs attention"} /> : (
        <div className="table-wrap">
          <table className="data">
            <thead><tr>
              <th>Item</th><th className="num">On hand</th><th className="num">Reorder at</th><th className="num">Sold · 7d</th><th className="num">Days left</th>
              {data.costs && <><th className="num">Avg cost</th><th className="num">Value</th><th className="num">Margin</th></>}
              <th>Status</th><th />
            </tr></thead>
            <tbody>{rows.map((i) => (
              <tr key={i.id}>
                <td><strong>{i.name}</strong><span className="cell-sub">{i.category}{i.available ? "" : " · marked sold out"}</span></td>
                <td className="num">{i.stock}</td>
                <td className="num">
                  {data.costs ? (
                    <input className="inline-number" type="number" min={0} defaultValue={i.low_stock} aria-label={`Reorder level for ${i.name}`}
                      onBlur={(e) => { const v = Number(e.target.value); if (Number.isInteger(v) && v >= 0 && v !== i.low_stock) void run(() => api(`${base}/inventory/items/${i.id}`, "PATCH", { low_stock: v }), `${i.name} reorders at ${v}.`); }} />
                  ) : i.low_stock}
                </td>
                <td className="num">{i.sold_7d}</td>
                <td className="num">{i.days_left === null ? "—" : i.days_left > 60 ? "60+" : i.days_left}</td>
                {data.costs && <>
                  <td className="num">{i.unit_cost == null ? "—" : money(i.unit_cost)}</td>
                  <td className="num">{i.value == null ? "—" : money(i.value)}</td>
                  <td className="num">{i.margin == null ? "—" : <span className={i.margin < 30 ? "text-warn" : ""}>{i.margin}%</span>}</td>
                </>}
                <td>{statusPill(i.status)}</td>
                <td><button type="button" className="card-link" onClick={() => onHistory(i.id)}>History <Icon name="arrow" size={14} /></button></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

type Line = { key: number; item: string; qty: string; cost: string; reason: string; note: string };
let lineKey = 0;
const blankLine = (): Line => ({ key: ++lineKey, item: "", qty: "", cost: "", reason: "expired", note: "" });

function LineRows({ lines, setLines, items, mode, costs }: { lines: Line[]; setLines: (l: Line[]) => void; items: StockItem[]; mode: "receive" | "waste"; costs: boolean }) {
  const update = (key: number, patch: Partial<Line>) => setLines(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const used = new Set(lines.map((l) => l.item));
  return (
    <div className="line-rows">
      {lines.map((l) => {
        const item = items.find((i) => i.id === l.item);
        return (
          <div className="line-row" key={l.key}>
            <label>Item
              <select value={l.item} required onChange={(e) => {
                const next = items.find((i) => i.id === e.target.value);
                update(l.key, { item: e.target.value, cost: l.cost || (next?.unit_cost ? String(next.unit_cost / 100) : "") });
              }}>
                <option value="">Choose…</option>
                {items.map((i) => <option key={i.id} value={i.id} disabled={used.has(i.id) && i.id !== l.item}>{i.name} ({i.stock} on hand)</option>)}
              </select>
            </label>
            <label>Quantity<input type="number" min={1} max={mode === "waste" ? item?.stock : undefined} required value={l.qty} onChange={(e) => update(l.key, { qty: e.target.value })} /></label>
            {mode === "receive" && costs && <label>Unit cost (₹)<input type="number" min={0} step="0.01" value={l.cost} onChange={(e) => update(l.key, { cost: e.target.value })} placeholder="Optional" /></label>}
            {mode === "waste" && <>
              <label>Reason<select value={l.reason} onChange={(e) => update(l.key, { reason: e.target.value })}>{wasteReasons.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></label>
              <label>Note<input value={l.note} maxLength={120} onChange={(e) => update(l.key, { note: e.target.value })} placeholder="Optional" /></label>
            </>}
            <button type="button" className="btn ghost sm" aria-label="Remove line" disabled={lines.length === 1} onClick={() => setLines(lines.filter((x) => x.key !== l.key))}><Icon name="close" size={14} /></button>
          </div>
        );
      })}
      <button type="button" className="btn ghost sm" disabled={lines.length >= items.length} onClick={() => setLines([...lines, blankLine()])}><Icon name="plus" /> Add another item</button>
    </div>
  );
}

function ReceiveDelivery({ data, base, run, busy }: { data: Overview; base: string; run: Run; busy: boolean }) {
  const qc = useQueryClient();
  const deliveries = useQuery({ queryKey: ["deliveries", base], queryFn: () => api<Delivery[]>(`${base}/inventory/deliveries`) });
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const total = lines.reduce((n, l) => n + (l.cost && l.qty ? toPaise(l.cost) * Number(l.qty) : 0), 0);
  const suppliers = [...new Set((deliveries.data ?? []).map((d) => d.supplier))];
  return (
    <div className="grid two">
      <Card title="Receive a delivery" subtitle="Stock goes up as soon as you save.">
        <form className="form-grid inventory-form" onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget, f = new FormData(form);
          void run(async () => {
            await api(`${base}/inventory/deliveries`, "POST", {
              supplier: f.get("supplier"), invoice: f.get("invoice") || undefined, note: f.get("note") || undefined,
              lines: lines.map((l) => ({ item: l.item, qty: Number(l.qty), unit_cost: data.costs && l.cost !== "" ? toPaise(l.cost) : undefined })),
            });
            form.reset(); setLines([blankLine()]);
            await qc.invalidateQueries();
          }, "Delivery saved. Stock updated.");
        }}>
          <label>Supplier<input name="supplier" required maxLength={100} list="supplier-list" placeholder="e.g. Metro Cash & Carry" /></label>
          <datalist id="supplier-list">{suppliers.map((s) => <option key={s} value={s} />)}</datalist>
          <label>Invoice number<input name="invoice" maxLength={60} placeholder="Optional" /></label>
          <LineRows lines={lines} setLines={setLines} items={data.items} mode="receive" costs={data.costs} />
          <label>Note<input name="note" maxLength={200} placeholder="Optional" /></label>
          {data.costs && total > 0 && <p className="dash-muted">Delivery cost {money(total)}. Each item's average cost updates with this price.</p>}
          <button type="submit" className="btn" disabled={busy}><Icon name="check" /> Save delivery</button>
        </form>
      </Card>
      <Card title="Recent deliveries" subtitle="Latest 15">
        {!deliveries.data?.length ? <Empty title="No deliveries yet" /> : (
          <ul className="feed">{deliveries.data.map((d) => (
            <li key={d.id}>
              <span className="feed-icon good"><Icon name="bag" /></span>
              <span><strong>{d.supplier}{d.invoice ? ` · ${d.invoice}` : ""}</strong><small>{d.lines.map((l) => `${l.qty}× ${l.item}`).join(", ")}</small><small>{d.received_by ?? ""}</small></span>
              <span className="feed-side"><time>{timeAgo(d.received_at)}</time>{d.total_cost != null && <b>{money(d.total_cost)}</b>}</span>
            </li>
          ))}</ul>
        )}
      </Card>
    </div>
  );
}

function RecordWastage({ data, base, run, busy }: { data: Overview; base: string; run: Run; busy: boolean }) {
  const qc = useQueryClient();
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const inStock = data.items.filter((i) => i.stock > 0);
  return (
    <Card title="Record wastage" subtitle="Anything thrown away or used without a sale. It comes off stock and shows in wastage totals.">
      {inStock.length === 0 ? <Empty title="Nothing in stock" /> : (
        <form className="form-grid inventory-form" onSubmit={(e) => {
          e.preventDefault();
          void run(async () => {
            await api(`${base}/inventory/wastage`, "POST", { lines: lines.map((l) => ({ item: l.item, qty: Number(l.qty), reason: l.reason, note: l.note || undefined })) });
            setLines([blankLine()]);
            await qc.invalidateQueries();
          }, "Wastage recorded.");
        }}>
          <LineRows lines={lines} setLines={setLines} items={inStock} mode="waste" costs={data.costs} />
          <button type="submit" className="btn" disabled={busy}><Icon name="check" /> Record wastage</button>
        </form>
      )}
    </Card>
  );
}

function StockCount({ data, base, run, busy }: { data: Overview; base: string; run: Run; busy: boolean }) {
  const qc = useQueryClient();
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [result, setResult] = useState<CountResult | null>(null);
  const filled = Object.entries(counts).filter(([, v]) => v !== "");
  return (
    <div className="grid two">
      <Card title="Count stock" subtitle="Enter what's on the shelf. Leave an item blank to skip it. Stock is set to your count.">
        <form onSubmit={(e) => {
          e.preventDefault();
          const note = String(new FormData(e.currentTarget).get("note") ?? "");
          void run(async () => {
            setResult(await api<CountResult>(`${base}/inventory/counts`, "POST", { note: note || undefined, lines: filled.map(([item, v]) => ({ item, counted: Number(v) })) }));
            setCounts({});
            await qc.invalidateQueries();
          }, "Count saved.");
        }}>
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Item</th><th className="num">Expected</th><th className="num">Counted</th></tr></thead>
              <tbody>{data.items.map((i) => (
                <tr key={i.id}>
                  <td>{i.name}</td>
                  <td className="num">{i.stock}</td>
                  <td className="num"><input className="inline-number" type="number" min={0} value={counts[i.id] ?? ""} aria-label={`Counted ${i.name}`} onChange={(e) => setCounts({ ...counts, [i.id]: e.target.value })} /></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <div className="form-row inventory-count-actions">
            <label>Note<input name="note" maxLength={200} placeholder="Optional, e.g. Weekly count" /></label>
            <button type="button" className="btn ghost sm" onClick={() => setCounts(Object.fromEntries(data.items.map((i) => [i.id, String(i.stock)])))}>Fill with expected</button>
            <button type="submit" className="btn" disabled={busy || filled.length === 0}><Icon name="check" /> Save count ({filled.length})</button>
          </div>
        </form>
      </Card>
      <Card title={result ? "Count result" : "Last count"} subtitle={result ? "Stock now matches what you counted." : undefined}>
        {result ? <>
          <p className={"notice" + (result.variance_units < 0 ? " bad" : "")}>
            {result.variance_units === 0 ? "Everything matched." : `${result.variance_units > 0 ? "+" : ""}${result.variance_units} units overall`}
            {result.variance_value !== undefined && result.variance_units !== 0 ? ` (${result.variance_value < 0 ? "−" : "+"}${money(Math.abs(result.variance_value))} at cost)` : ""}
          </p>
          <ul className="feed">{result.lines.filter((l) => l.difference !== 0).map((l) => (
            <li key={l.item}><span className={"feed-icon " + (l.difference < 0 ? "bad" : "info")}><Icon name={l.difference < 0 ? "down" : "up"} /></span>
              <span><strong>{l.name}</strong><small>Expected {l.expected}, counted {l.counted}</small></span><b>{l.difference > 0 ? "+" : ""}{l.difference}</b></li>
          ))}</ul>
        </> : data.summary.last_count ? (
          <p className="dash-muted">{timeAgo(data.summary.last_count.counted_at)} by {data.summary.last_count.counted_by}: {data.summary.last_count.items_counted} items,
            {" "}{data.summary.last_count.variance_units === 0 ? "no difference" : `${data.summary.last_count.variance_units > 0 ? "+" : ""}${data.summary.last_count.variance_units} units`}
            {data.summary.last_count.variance_value ? ` (${money(data.summary.last_count.variance_value)})` : ""}.</p>
        ) : <Empty title="No counts yet">Counting regularly catches theft, breakage and mistakes early.</Empty>}
      </Card>
    </div>
  );
}

function History({ data, base, item, setItem }: { data: Overview; base: string; item: string; setItem: (v: string) => void }) {
  const history = useQuery({ queryKey: ["stock-history", base, item], queryFn: () => api<Movement[]>(`${base}/inventory/history${item ? `?item=${item}` : ""}`) });
  return (
    <Card title="Stock history" subtitle="Every change, newest first (latest 150)" action={
      <select aria-label="Filter by item" value={item} onChange={(e) => setItem(e.target.value)}>
        <option value="">All items</option>{data.items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
      </select>}>
      {history.isPending ? <p className="dash-muted">Loading…</p> : !history.data?.length ? <Empty title="No stock changes yet" /> : (
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>When</th><th>Item</th><th>Change</th><th className="num">Qty</th><th className="num">Balance</th><th>Details</th></tr></thead>
            <tbody>{history.data.map((m) => {
              const [label, tone] = kindNames[m.kind] ?? [m.kind, "muted"];
              return (
                <tr key={m.id}>
                  <td>{timeAgo(m.created)}<span className="cell-sub">{m.actor ?? ""}</span></td>
                  <td>{m.item}</td>
                  <td><span className={"pill " + tone}><i />{label}</span></td>
                  <td className={"num " + (m.change < 0 ? "text-bad" : "text-good")}>{m.change > 0 ? "+" : ""}{m.change}</td>
                  <td className="num">{m.balance}</td>
                  <td>{m.order_code ? <span className="code">Order {m.order_code}</span> : m.reason}{m.invoice ? ` · ${m.invoice}` : ""}{data.costs && m.unit_cost != null && m.kind === "delivery" ? ` · ${money(m.unit_cost)} each` : ""}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
