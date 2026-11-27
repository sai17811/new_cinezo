/**
 * Counter POS. Tap items, take UPI (a single-use QR from the theatre's own Razorpay
 * account, confirmed automatically) or cash into the shift's drawer, then hand over
 * or send to the kitchen. Prices, stock and offers are the same as seat orders.
 */
import React, { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import { api, money } from "../shared/api";
import { Icon } from "./icons";
import { Card, Empty, StatusPill, timeAgo } from "./Shell";

type Item = { id: string; name: string; price: number; stock: number; available: boolean; category?: string };
type Quote = { subtotal: number; discount: number; total: number; offer: { name: string; code: string | null } | null };
type Shift = {
  id: string; opened_at: string; opened_by: string; closed_at: string | null; closed_by: string | null; opening_float: number;
  cash: { count: number; amount: number }; upi: { count: number; amount: number }; cash_refunds: number;
  expected_cash: number; counted_cash: number | null; difference: number | null; note: string | null;
};
type Sale = {
  id: string; code: string; state: string; total: number; subtotal: number; discount: number; kitchen: boolean; created: string;
  payment: "cash" | "upi_qr" | null; image_url: string | null; upi: string | null; offer: string | null; offer_code: string | null;
  seller: { name?: string; gstin?: string; fssai?: string }; items: { name: string; qty: number; price: number; discount_paise: number; tax_paise: number }[];
};
type RecentSale = { id: string; code: string; state: string; total: number; created: string; kitchen: boolean; payment: string | null };

const rupeesIn = (value: string) => Math.round(Number(value) * 100);
const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });
const methodName = (m: string | null) => (m === "cash" ? "Cash" : m === "upi_qr" ? "UPI" : "—");

export default function PosView({ base, items, localPreview }: { base: string; items?: Item[]; localPreview: boolean }) {
  const qc = useQueryClient();
  const shift = useQuery({ queryKey: ["pos-shift", base], queryFn: () => api<{ open: Shift | null; recent: Shift[] }>(`${base}/pos/shift`), refetchInterval: 30000 });
  const recent = useQuery({ queryKey: ["pos-recent", base], queryFn: () => api<RecentSale[]>(`${base}/pos/sales`) });
  const [cart, setCart] = useState<Record<string, number>>({});
  const [category, setCategory] = useState("All");
  const [promo, setPromo] = useState(""), [code, setCode] = useState("");
  const [kitchen, setKitchen] = useState(false);
  const [cashMode, setCashMode] = useState(false), [given, setGiven] = useState("");
  const [sale, setSale] = useState<Sale | null>(null);
  const [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [saleKey, setSaleKey] = useState(() => crypto.randomUUID());

  const sellable = (items ?? []).filter((i) => i.available);
  const lines = Object.entries(cart).filter(([, q]) => q > 0).map(([id, qty]) => ({ id, qty }));
  const quote = useQuery({
    queryKey: ["pos-quote", base, JSON.stringify(lines), code],
    queryFn: () => api<Quote>(`${base}/pos/quote`, "POST", { items: lines, promoCode: code || undefined }),
    enabled: lines.length > 0,
    retry: false,
  });
  useEffect(() => {
    if (quote.error && code) { setError(quote.error.message); setCode(""); }
  }, [quote.error, code]);
  const total = quote.data?.total ?? lines.reduce((n, l) => n + (sellable.find((i) => i.id === l.id)?.price ?? 0) * l.qty, 0);
  const cats = useMemo(() => ["All", ...new Set(sellable.map((i) => i.category ?? "Menu"))], [sellable]);
  const open = shift.data?.open ?? null;

  // While a UPI QR is showing, ask the server every 2 seconds (it checks Razorpay, throttled).
  useEffect(() => {
    if (!sale || sale.state !== "PENDING_PAYMENT") return;
    const timer = setInterval(async () => {
      try {
        const next = await api<Sale>(`${base}/pos/sales/${sale.id}`);
        if (next.state !== sale.state) { setSale(next); void qc.invalidateQueries(); }
      } catch { /* keep polling */ }
    }, 2000);
    return () => clearInterval(timer);
  }, [sale, base, qc]);

  async function run(work: () => Promise<void>) {
    setError("");
    setBusy(true);
    try { await work(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const add = (id: string, delta: number) => setCart((c) => ({ ...c, [id]: Math.max(0, Math.min(20, (c[id] ?? 0) + delta)) }));
  function reset() {
    setCart({}); setPromo(""); setCode(""); setKitchen(false); setCashMode(false); setGiven(""); setSale(null); setError("");
    setSaleKey(crypto.randomUUID());
  }
  const charge = (payment: "upi" | "cash") => run(async () => {
    const result = await api<Sale>(`${base}/pos/sales`, "POST", {
      items: lines, promoCode: code || undefined, payment, kitchen, cashGiven: payment === "cash" && given ? rupeesIn(given) : undefined,
    }, { "idempotency-key": saleKey });
    setSale(result);
    await qc.invalidateQueries();
  });
  const cashGiven = given ? rupeesIn(given) : total;
  const change = cashGiven - total;

  return (
    <div className="pos">
      <ShiftBar base={base} data={shift.data} />
      {error && <p className="notice bad" role="alert">{error}</p>}
      <div className="pos-grid">
        <Card title="Menu" subtitle={sellable.length ? "Tap to add" : undefined}>
          {sellable.length === 0 ? <Empty title="Nothing to sell yet">Add items in Menu & stock.</Empty> : <>
            <div className="pos-cats" role="tablist" aria-label="Categories">
              {cats.map((c) => <button key={c} type="button" role="tab" aria-selected={c === category} className={c === category ? "on" : ""} onClick={() => setCategory(c)}>{c}</button>)}
            </div>
            <div className="pos-items">
              {sellable.filter((i) => category === "All" || (i.category ?? "Menu") === category).map((i) => {
                const inCart = cart[i.id] ?? 0, out = i.stock <= inCart;
                return (
                  <button key={i.id} type="button" className={"pos-item" + (inCart ? " picked" : "")} disabled={out || Boolean(sale)} onClick={() => add(i.id, 1)}>
                    <strong>{i.name}</strong>
                    <span>{money(i.price)}</span>
                    <small>{i.stock === 0 ? "Sold out" : i.stock <= 10 ? `${i.stock} left` : ""}</small>
                    {inCart > 0 && <b className="pos-count">{inCart}</b>}
                  </button>
                );
              })}
            </div>
          </>}
        </Card>

        <Card title={sale ? (sale.state === "PENDING_PAYMENT" ? "Waiting for UPI" : "Sale complete") : "Current sale"} className="pos-cart">
          {sale ? <SalePanel sale={sale} base={base} localPreview={localPreview} busy={busy} run={run} setSale={setSale} onNew={reset} /> : <>
            {lines.length === 0 ? <Empty title="No items yet">Tap items on the left.</Empty> : (
              <ul className="pos-lines">
                {lines.map((l) => {
                  const item = sellable.find((i) => i.id === l.id);
                  return (
                    <li key={l.id}>
                      <span>{item?.name}<small>{money(item?.price ?? 0)} each</small></span>
                      <span className="pos-qty">
                        <button type="button" aria-label={`One less ${item?.name}`} onClick={() => add(l.id, -1)}>−</button>
                        <b>{l.qty}</b>
                        <button type="button" aria-label={`One more ${item?.name}`} disabled={(item?.stock ?? 0) <= l.qty} onClick={() => add(l.id, 1)}>+</button>
                      </span>
                      <strong>{money((item?.price ?? 0) * l.qty)}</strong>
                    </li>
                  );
                })}
              </ul>
            )}
            <form className="pos-promo" onSubmit={(e) => { e.preventDefault(); setError(""); setCode(promo.trim().toUpperCase()); }}>
              <input aria-label="Promo code" value={promo} onChange={(e) => setPromo(e.target.value)} placeholder="Promo code" maxLength={20} className="code-input" />
              {code ? <button type="button" className="btn ghost sm" onClick={() => { setCode(""); setPromo(""); }}>Remove</button>
                : <button type="submit" className="btn ghost sm" disabled={!promo.trim() || !lines.length}>Apply</button>}
            </form>
            <dl className="pos-totals">
              {quote.data && quote.data.discount > 0 && <>
                <div><dt>Subtotal</dt><dd>{money(quote.data.subtotal)}</dd></div>
                <div className="saving"><dt>{quote.data.offer?.name}{quote.data.offer?.code ? ` · ${quote.data.offer.code}` : ""}</dt><dd>−{money(quote.data.discount)}</dd></div>
              </>}
              <div className="grand"><dt>Total</dt><dd>{money(total)}</dd></div>
            </dl>
            <label className="check-row"><input type="checkbox" checked={kitchen} onChange={(e) => setKitchen(e.target.checked)} /> Send to kitchen (made to order)</label>
            {cashMode ? (
              <div className="pos-cash">
                <label>Cash received (₹)<input type="number" min={0} step="1" inputMode="decimal" value={given} onChange={(e) => setGiven(e.target.value)} placeholder={String(total / 100)} /></label>
                <div className="pos-quick">
                  {[total, Math.ceil(total / 10000) * 10000, Math.ceil(total / 50000) * 50000, Math.ceil(total / 200000) * 200000]
                    .filter((v, i, all) => all.indexOf(v) === i)
                    .map((v) => <button key={v} type="button" className="btn ghost sm" onClick={() => setGiven(String(v / 100))}>{v === total ? "Exact" : money(v)}</button>)}
                </div>
                <p className={"pos-change" + (change < 0 ? " short" : "")}>{change < 0 ? `${money(-change)} short` : `Change ${money(change)}`}</p>
                <div className="form-row">
                  <button type="button" className="btn ghost" onClick={() => setCashMode(false)}>Back</button>
                  <button type="button" className="btn" disabled={busy || change < 0 || !lines.length || quote.isFetching} onClick={() => void charge("cash")}>Take {money(total)} cash</button>
                </div>
              </div>
            ) : (
              <div className="pos-pay">
                <button type="button" className="btn" disabled={busy || !lines.length || quote.isFetching} onClick={() => void charge("upi")}><Icon name="qr" /> UPI QR · {money(total)}</button>
                <button type="button" className="btn ghost" disabled={busy || !lines.length || !open} title={open ? undefined : "Open a shift to take cash"} onClick={() => setCashMode(true)}><Icon name="rupee" /> Cash</button>
              </div>
            )}
            {!open && <p className="dash-muted">Open a shift above to take cash. UPI works without one.</p>}
          </>}
        </Card>
      </div>

      <Card title="Today's counter sales" subtitle="Latest 20">
        {!recent.data?.length ? <Empty title="No counter sales yet" /> : (
          <div className="table-wrap">
            <table className="data">
              <thead><tr><th>Sale</th><th>Paid by</th><th className="num">Total</th><th>Status</th><th>Time</th></tr></thead>
              <tbody>{recent.data.map((r) => (
                <tr key={r.id}>
                  <td><span className="code">{r.code}</span>{r.kitchen && <span className="cell-sub">Sent to kitchen</span>}</td>
                  <td>{methodName(r.payment)}</td>
                  <td className="num">{money(r.total)}</td>
                  <td>{r.state === "PENDING_PAYMENT" ? <span className="pill info"><i />Waiting for UPI</span> : <StatusPill state={r.state} />}</td>
                  <td>{timeAgo(r.created)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

function SalePanel({ sale, base, localPreview, busy, run, setSale, onNew }: {
  sale: Sale; base: string; localPreview: boolean; busy: boolean; run: (w: () => Promise<void>) => Promise<void>; setSale: (s: Sale) => void; onNew: () => void;
}) {
  const qc = useQueryClient();
  const [qr, setQr] = useState<string | null>(sale.image_url);
  useEffect(() => {
    // Razorpay gives an image; the local preview gives a UPI link to draw.
    if (sale.image_url) setQr(sale.image_url);
    else if (sale.upi) void QRCode.toDataURL(sale.upi, { margin: 1, width: 320 }).then(setQr);
  }, [sale.image_url, sale.upi]);

  if (sale.state === "PENDING_PAYMENT")
    return (
      <div className="pos-qr">
        {qr ? <img src={qr} alt={`UPI QR code for ${money(sale.total)}`} width={240} height={240} /> : <p className="dash-muted">Preparing QR…</p>}
        <strong>{money(sale.total)}</strong>
        <p className="dash-muted" role="status">Ask the customer to scan with any UPI app. This confirms by itself once paid.</p>
        <div className="form-row">
          <button type="button" className="btn ghost" disabled={busy} onClick={() => void run(async () => {
            await api(`${base}/pos/sales/${sale.id}/cancel`, "POST");
            await qc.invalidateQueries();
            onNew();
          })}>Cancel sale</button>
          {localPreview && <button type="button" className="btn" disabled={busy} onClick={() => void run(async () => {
            setSale(await api<Sale>(`${base}/pos/sales/${sale.id}/test-payment`, "POST"));
            await qc.invalidateQueries();
          })}>Simulate customer payment</button>}
        </div>
        {localPreview && <small className="dash-muted">Local preview: the QR isn't a real payment request.</small>}
      </div>
    );

  return (
    <div className="pos-done">
      <div className="pos-receipt" id="pos-receipt">
        <p className="pos-receipt-head"><strong>{sale.seller.name}</strong>{sale.seller.gstin && <small>GSTIN {sale.seller.gstin}</small>}</p>
        <p className="code">Sale {sale.code} · {timeOf(sale.created)}</p>
        <ul>{sale.items.map((i) => <li key={i.name}><span>{i.qty}× {i.name}</span><span>{money(i.price * i.qty)}</span></li>)}</ul>
        {sale.discount > 0 && <p className="saving"><span>{sale.offer}{sale.offer_code ? ` · ${sale.offer_code}` : ""}</span><span>−{money(sale.discount)}</span></p>}
        <p className="grand"><span>Paid by {methodName(sale.payment)}</span><span>{money(sale.total)}</span></p>
        <small>Prices include GST{sale.items.some((i) => i.tax_paise) ? ` (${money(sale.items.reduce((n, i) => n + i.tax_paise, 0))})` : ""}.</small>
      </div>
      <p className="pill good"><i />{sale.kitchen ? "Sent to the kitchen board" : "Handed over"}</p>
      <div className="form-row">
        <button type="button" className="btn ghost" onClick={() => window.print()}><Icon name="download" /> Print receipt</button>
        <button type="button" className="btn" onClick={onNew}><Icon name="plus" /> New sale</button>
      </div>
    </div>
  );
}

function ShiftBar({ base, data }: { base: string; data?: { open: Shift | null; recent: Shift[] } }) {
  const qc = useQueryClient();
  const [error, setError] = useState(""), [closing, setClosing] = useState(false), [closed, setClosed] = useState<Shift | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const open = data?.open;
  async function send(path: string, body: unknown) {
    setError("");
    try {
      const result = await api<unknown>(`${base}/pos/shift${path}`, "POST", body);
      if (path === "/close") { setClosed(result as Shift); setClosing(false); }
      await qc.invalidateQueries();
    } catch (e) { setError((e as Error).message); }
  }
  return (
    <Card className="pos-shift" title={open ? `Shift open since ${timeOf(open.opened_at)}` : "No shift open"} subtitle={open ? `Opened by ${open.opened_by} with a ${money(open.opening_float)} float` : "Open a shift with the cash float in the drawer to take cash."}
      action={data?.recent.length ? <button type="button" className="card-link" onClick={() => setShowHistory((v) => !v)}>{showHistory ? "Hide" : "Past shifts"}</button> : undefined}>
      {error && <p className="notice bad" role="alert">{error}</p>}
      {closed && <ShiftResult shift={closed} />}
      {open ? (
        <>
          <div className="pos-shift-stats">
            <span>Cash <b>{money(open.cash.amount)}</b><small>{open.cash.count} sale{open.cash.count === 1 ? "" : "s"}</small></span>
            <span>UPI <b>{money(open.upi.amount)}</b><small>{open.upi.count} sale{open.upi.count === 1 ? "" : "s"}</small></span>
            <span>Expected in drawer <b>{money(open.expected_cash)}</b><small>float + cash − cash refunds</small></span>
          </div>
          {closing ? (
            <form className="form-row" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); void send("/close", { counted_cash: rupeesIn(String(f.get("counted"))), note: String(f.get("note") ?? "") || undefined }); }}>
              <label>Cash counted in drawer (₹)<input name="counted" type="number" min={0} step="0.01" required /></label>
              <label>Note (optional)<input name="note" maxLength={200} placeholder="e.g. ₹20 note torn" /></label>
              <button type="button" className="btn ghost" onClick={() => setClosing(false)}>Cancel</button>
              <button type="submit" className="btn">Close shift</button>
            </form>
          ) : <button type="button" className="btn ghost sm" onClick={() => { setClosed(null); setClosing(true); }}>Count drawer & close shift</button>}
        </>
      ) : (
        <form className="form-row" onSubmit={(e) => { e.preventDefault(); setClosed(null); void send("", { opening_float: rupeesIn(String(new FormData(e.currentTarget).get("float"))) }); }}>
          <label>Opening float (₹)<input name="float" type="number" min={0} step="0.01" required placeholder="e.g. 2000" /></label>
          <button type="submit" className="btn"><Icon name="plus" /> Open shift</button>
        </form>
      )}
      {showHistory && data && (
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>Shift</th><th className="num">Cash sales</th><th className="num">UPI sales</th><th className="num">Expected</th><th className="num">Counted</th><th className="num">Difference</th></tr></thead>
            <tbody>{data.recent.map((s) => (
              <tr key={s.id}>
                <td>{new Date(s.opened_at).toLocaleDateString("en-IN", { day: "numeric", month: "short" })} {timeOf(s.opened_at)}–{s.closed_at ? timeOf(s.closed_at) : ""}<span className="cell-sub">{s.closed_by}{s.note ? ` · ${s.note}` : ""}</span></td>
                <td className="num">{money(s.cash.amount)}</td>
                <td className="num">{money(s.upi.amount)}</td>
                <td className="num">{money(s.expected_cash)}</td>
                <td className="num">{s.counted_cash === null ? "—" : money(s.counted_cash)}</td>
                <td className="num"><Difference value={s.difference} /></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function Difference({ value }: { value: number | null }) {
  if (value === null) return <>—</>;
  if (value === 0) return <span className="pill good"><i />Balanced</span>;
  return <span className={"pill " + (value < 0 ? "bad" : "warn")}><i />{value < 0 ? `${money(-value)} short` : `${money(value)} over`}</span>;
}

function ShiftResult({ shift }: { shift: Shift }) {
  return (
    <p className={"notice" + (shift.difference && shift.difference < 0 ? " bad" : "")} role="status">
      Shift closed. Expected {money(shift.expected_cash)}, counted {money(shift.counted_cash ?? 0)}: <Difference value={shift.difference} />. Cash {money(shift.cash.amount)} · UPI {money(shift.upi.amount)}.
    </p>
  );
}
