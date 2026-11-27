import SeatSheet from "./SeatSheet";
import React, { useState } from "react";
import "./store-reports.css";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, money } from "../shared/api";
type Item = {
  id: string;
  name: string;
  price: number;
  stock: number;
  available: boolean;
};
type Ticket = { id: string; code: string; reason: string; status: string };
export default function OwnerTools({ store }: { store: string }) {
  const q = useQueryClient(),
    [message, setMessage] = useState(""),
    [link, setLink] = useState("");
  const base = "/stores/" + store;
  const items = useQuery({
    queryKey: ["items", store],
    queryFn: () => api<Item[]>(base + "/menu"),
  });
  const issues = useQuery({
    queryKey: ["issues", store],
    queryFn: () => api<Ticket[]>(base + "/issues"),
    refetchInterval: 5000,
  });
  async function run(fn: () => Promise<unknown>) {
    try {
      setMessage("");
      await fn();
      await q.invalidateQueries();
    } catch (e) {
      setMessage((e as Error).message);
    }
  }
  return (
    <>
      <section>
        <h2>Menu and stock</h2>
        {items.data?.map((i) => (
          <p key={i.id}>
            {i.name} · {money(i.price)} · {i.stock} in stock{" "}
            <button
              type="button"
              onClick={() =>
                run(() =>
                  api(base + "/menu/" + i.id, "PATCH", {
                    available: !i.available,
                  }),
                )
              }
            >
              {i.available ? "Mark sold out" : "Make available"}
            </button>
          </p>
        ))}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            void run(() =>
              api(base + "/menu", "POST", {
                name: f.get("name"),
                price: Math.round(Number(f.get("price")) * 100),
                stock: Number(f.get("stock")),
              }),
            );
          }}
        >
          <label>
            Item name <input name="name" required />
          </label>
          <label>
            Price in rupees{" "}
            <input type="number" min=".01" step=".01" name="price" required />
          </label>
          <label>
            Opening stock <input type="number" min="0" name="stock" required />
          </label>
          <button type="submit">Add menu item</button>
        </form>
      </section>
      <section>
        <h2>Invite a runner</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const email = new FormData(e.currentTarget).get("email");
            void run(async () => {
              const r = await api<{ invite: string }>(
                base + "/invites",
                "POST",
                { email },
              );
              setLink(location.origin + "/staff/join#" + r.invite);
            });
          }}
        >
          <label>
            Runner email <input type="email" name="email" required />
          </label>
          <button type="submit">Create invitation</button>
        </form>
        {link && (
          <p>
            Share this private invitation with the runner{" "}
            <input readOnly value={link} aria-label="Private invitation" />
          </p>
        )}
      </section>
      <section>
        <h2>Customer issues</h2>
        {issues.data?.map((t) => (
          <article key={t.id}>
            {t.code} · {t.reason} · {t.status}
            {t.status === "open" && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const resolution = new FormData(e.currentTarget).get(
                    "resolution",
                  );
                  void run(() =>
                    api(base + "/issues/" + t.id + "/resolve", "POST", {
                      resolution,
                    }),
                  );
                }}
              >
                <label>
                  Resolution <input name="resolution" required />
                </label>
                <button type="submit">Resolve</button>
              </form>
            )}
          </article>
        ))}
        {issues.data?.length === 0 && <p>No reported issues.</p>}
      </section>
      <StoreReports store={store} />
      <SeatSheet store={store} />
      <p role="alert">
        {message || items.error?.message || issues.error?.message}
      </p>
    </>
  );
}


type StoreReport = {
  from: string; to: string; timezone: string;
  summary: { paidOrders:number; grossPaise:number; discountPaise:number;
    seatOrders:number; pickupOrders:number; counterOrders:number; completedOrders:number; cancelledPaidOrders:number;
    refundPaise:number; refundMovements:number; };
  daily: Array<{day:string;paid_orders:number;gross_paise:number;discount_paise:number;seat_orders:number;counter_orders:number;pickup_orders:number;completed_orders:number;cancelled_paid_orders:number}>;
  topItems: Array<{name:string;quantity:number;itemSalesPaise:number}>;
  caveats: string[];
};
export function StoreReports({ store }: {store:string}) {
  const [period,setPeriod] = useState("7");
  const [from,setFrom] = useState("");
  const [to,setTo] = useState("");
  const filters = period === "custom" ? (from && to ? `from=${from}&to=${to}` : "") : `days=${period}`;
  const valid = period !== "custom" || Boolean(from && to && to >= from && (Date.parse(to)-Date.parse(from))<=365*86400000);
  const reports = useQuery({
    queryKey:["store-reports",store,filters],
    queryFn:()=>api<StoreReport>(`/stores/${store}/reports?${filters}`),
    enabled:valid && Boolean(filters),
  });
  const r = reports.data;
  return <section className="cinezo-reports" aria-label="Store reports">
    <div className="cinezo-reports-head"><div><h2>Theatre sales intelligence</h2><p>Paid sales, offer discounts, refunds and fulfilment. Reporting timezone: IST.</p></div>
      <label>Reporting period <select aria-label="Reporting period" value={period} onChange={e=>setPeriod(e.target.value)}>
        <option value="1">Today</option><option value="3">Last 3 days</option><option value="7">Last 7 days</option><option value="15">Last 15 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="365">Last 365 days</option><option value="custom">Custom date range</option>
      </select></label>
    </div>
    {period === "custom" && <div className="cinezo-report-filters"><label>From <input type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label><label>To <input type="date" value={to} onChange={e=>setTo(e.target.value)}/></label></div>}
    {!valid && <p role="alert">Select a valid range of up to 366 days.</p>}
    {reports.isPending && valid && <p>Loading verified order statistics…</p>}
    {reports.error && <p role="alert">{reports.error.message}</p>}
    {r && <><p>Reporting period: {r.from} to {r.to}</p>
      <div className="cinezo-report-kpis">
        {([ ["Paid orders",String(r.summary.paidOrders)], ["Captured sales",money(r.summary.grossPaise)], ["Offer discounts",money(r.summary.discountPaise)], ["Refunds processed",money(r.summary.refundPaise)], ["Kept after refunds",money(r.summary.grossPaise - r.summary.refundPaise)], ["Seat delivery",String(r.summary.seatOrders)], ["Counter pickup",String(r.summary.pickupOrders)], ["Counter sales (POS)",String(r.summary.counterOrders)] ] as const).map(([label,value])=><div className="cinezo-report-kpi" key={label}><small>{label}</small><strong>{value}</strong></div>)}
      </div>
      <div className="cinezo-report-table-scroll"><table className="cinezo-report-table"><caption>Daily order performance</caption><thead><tr><th>Date</th><th>Orders</th><th>Sales</th><th>Discounts</th><th>Seat</th><th>Pickup</th><th>Completed</th></tr></thead><tbody>{r.daily.map(d=><tr key={d.day}><td>{d.day}</td><td>{d.paid_orders}</td><td>{money(d.gross_paise)}</td><td>{money(d.discount_paise)}</td><td>{d.seat_orders}</td><td>{d.pickup_orders}</td><td>{d.completed_orders}</td></tr>)}</tbody></table></div>
      <h3>Top-selling menu items</h3><div className="cinezo-report-table-scroll"><table className="cinezo-report-table"><thead><tr><th>Menu item</th><th>Units sold</th><th>Sales</th></tr></thead><tbody>{r.topItems.map(x=><tr key={x.name}><td>{x.name}</td><td>{x.quantity}</td><td>{money(x.itemSalesPaise)}</td></tr>)}</tbody></table></div>
      <a className="cinezo-report-export" href={`/api/v1/stores/${store}/reports.csv?${filters}`}>Export daily CSV</a>
      <details><summary>How these figures are calculated</summary>{r.caveats.map(c=><p key={c}>{c}</p>)}</details>
    </>}
  </section>;
}
