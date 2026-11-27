/**
 * Order tracking for a theatre-wide cart. The customer paid once; each counter makes its
 * part, so progress is shown per counter under one headline for the whole order.
 */
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../shared/api";
import { useLive } from "../../shared/live";
import { trackBasket } from "./cart";
import { Header } from "./Header";
import { type Basket, type BasketOrder, rupees, seatParts } from "./model";

const CLOSED = ["EXPIRED", "CANCELLED"];
const STEPS = {
  seat: [["RECEIVED", "Confirmed"], ["PREPARING", "Preparing"], ["READY", "Ready"], ["OUT_FOR_DELIVERY", "On the way"], ["DELIVERED", "Delivered"]],
  pickup: [["RECEIVED", "Confirmed"], ["PREPARING", "Preparing"], ["READY", "Ready"], ["COLLECTED", "Collected"]],
} as const;
const rank = (method: "seat" | "pickup", state: string) => (STEPS[method] as readonly (readonly string[])[]).findIndex(([s]) => s === state);

/** One headline for the whole order, from the least-advanced counter that's still open. */
function headline(b: Basket): { title: string; note: string } {
  const live = b.orders.filter((o) => !CLOSED.includes(o.state));
  const seat = seatParts(b.seat).seat;
  if (!live.length) {
    if (b.orders.every((o) => o.state === "EXPIRED")) return { title: "Payment wasn't completed", note: "Nothing was charged and the order wasn't placed. You can order again from the menu." };
    return { title: "Order cancelled", note: "Your payment is refunded to the original method, usually within 5–7 working days." };
  }
  if (live.some((o) => o.state === "PENDING_PAYMENT")) return { title: "Waiting for payment", note: "Your order goes to the counters as soon as you pay." };
  const cancelledPart = b.orders.some((o) => o.state === "CANCELLED") ? " One counter couldn't make its part and refunded it." : "";
  if (live.every((o) => o.state === "HELD")) return { title: "Saved for the interval", note: `The counters start on it when the interval begins.${cancelledPart}` };
  const done = b.method === "seat" ? "DELIVERED" : "COLLECTED";
  if (live.every((o) => o.state === done)) return { title: "Enjoy the show", note: b.method === "seat" ? `Everything was delivered to ${seat}.` : "Everything has been collected." };
  if (b.method === "pickup" && live.some((o) => o.state === "READY")) {
    const ready = live.filter((o) => o.state === "READY").map((o) => o.store);
    return { title: "Ready to collect", note: `Show your code at ${ready.join(" and ")}.${cancelledPart}` };
  }
  if (b.method === "seat" && live.some((o) => o.state === "OUT_FOR_DELIVERY")) return { title: `On its way to ${seat}`, note: `A runner is bringing your order.${cancelledPart}` };
  if (live.some((o) => o.state === "PREPARING" || o.state === "READY")) return { title: "Being prepared", note: (b.method === "seat" ? `We'll bring it to ${seat}.` : "We'll tell you when it's ready to collect.") + cancelledPart };
  return { title: "Order confirmed", note: `The counters have your order and will start on it in a moment.${cancelledPart}` };
}

export default function Track({
  id, collection, local, payNow, onMenu,
}: { id: string; collection: string | null; local: boolean; payNow: boolean; onMenu?: () => void }) {
  const basket = useQuery({ queryKey: ["basket", id], queryFn: () => api<Basket>(`/baskets/${id}`), refetchInterval: 15000 });
  useLive(`/baskets/${id}/events`, "basket", id);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const b = basket.data;
  const pending = b?.orders.some((o) => o.state === "PENDING_PAYMENT") ?? false;

  async function pay() {
    setBusy(true);
    setMsg("");
    try {
      if (local) await api(`/baskets/${id}/test-payment`, "POST");
      else await (await import("../../shared/gateway")).openCheckout(`/baskets/${id}`);
      await basket.refetch();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  // Razorpay opens straight after "Pay" in the cart; the local preview waits for the test button.
  const opened = useRef(false);
  useEffect(() => {
    if (payNow && !local && pending && !opened.current) {
      opened.current = true;
      void pay();
    }
  });

  // A tracking link that no longer works (the cookie lasts a day) stops being offered on the menu.
  useEffect(() => {
    if (basket.error) trackBasket(null);
  }, [basket.error]);
  if (basket.error) return <div className="oa"><div className="oa-empty"><h1>Order not found</h1><p>{basket.error.message}</p>{onMenu && <button type="button" className="oa-btn primary" onClick={onMenu}>Back to the menu</button>}</div></div>;
  if (!b) return <div className="oa"><p className="oa-muted" role="status">Loading your order…</p></div>;

  const head = headline(b);
  const live = b.orders.filter((o) => !CLOSED.includes(o.state));
  const cancellable = live.length > 0 && live.every((o) => o.state === "RECEIVED" || o.state === "HELD");
  const showCode = b.method === "pickup" && collection && live.some((o) => o.state !== "COLLECTED" && o.state !== "PENDING_PAYMENT");

  return (
    <div className="oa">
      <Header
        eyebrow={b.theatre}
        title={head.title}
        live
        seat={seatParts(b.seat).seat}
        note={b.deliver_at === "interval" ? "Interval" : b.method === "seat" ? "To seat" : "Pickup"}
      />
      <p className="oa-lede">{head.note}</p>

      {pending && (
        <div className="oa-paybox">
          <button type="button" className="oa-btn primary wide" disabled={busy} onClick={pay}>
            <span>{busy ? "Processing…" : local ? "Complete test payment" : "Pay"}</span><span>{rupees(b.total)}</span>
          </button>
          <p className="oa-fineprint">{local ? "Local preview: no real money moves." : `Paid to ${b.theatre} through Razorpay. Unpaid orders are released after 15 minutes.`}</p>
        </div>
      )}

      {showCode && (
        <div className="oa-code">
          <span>Collection code</span>
          <strong>{collection}</strong>
          <small>Show it at {b.orders.length > 1 ? "each counter" : "the counter"}</small>
        </div>
      )}

      <ol className="oa-parts">
        {b.orders.map((o) => <Part key={o.id} o={o} method={b.method} />)}
      </ol>

      <Bill b={b} />

      {!pending && (
        <div className="oa-help">
          {cancellable && (
            <button type="button" className="oa-btn ghost" disabled={busy} onClick={async () => {
              if (!confirm("Cancel this order? You'll get a full refund.")) return;
              setBusy(true);
              try { await api(`/baskets/${id}/cancel`, "POST"); await basket.refetch(); } catch (e) { setMsg((e as Error).message); } finally { setBusy(false); }
            }}>Cancel order</button>
          )}
          <Report b={b} onDone={setMsg} />
        </div>
      )}
      {msg && <p className={/received|sent/i.test(msg) ? "oa-muted" : "oa-error"} role="status">{msg}</p>}
      {onMenu && (
        <div className="oa-bar">
          <button type="button" className="oa-btn ghost wide" onClick={onMenu}><span>Order something else</span><span>Menu →</span></button>
        </div>
      )}
    </div>
  );
}

/** Words for the steps a counter order has been through, as shown under its progress bar. */
const STEP_NAMES: Record<string, string> = {
  captured: "Paid", release: "Sent to the kitchen", accept: "Preparing", ready: "Ready",
  dispatch: "On the way", deliver: "Delivered", collect: "Collected", reject: "Cancelled",
};
const clock = (at: string) => new Date(at).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });

/** The current time, refreshed every 30 seconds so estimates count down without a reload. */
function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * "ready in about N min" for an order the counter is working on: its usual time to ready,
 * counted from payment (or from the interval release for interval orders).
 */
function readyIn(o: BasketOrder, now: number) {
  if (o.state !== "RECEIVED" && o.state !== "PREPARING") return null;
  const start = [...o.steps].reverse().find((s) => s.action === "release" || s.action === "captured");
  if (!start) return null;
  const left = Math.ceil((new Date(start.at).getTime() + o.ready_minutes * 60000 - now) / 60000);
  return left > 1 ? `ready in about ${left} min` : "ready any minute";
}

function Part({ o, method }: { o: BasketOrder; method: "seat" | "pickup" }) {
  const now = useNow();
  const steps = STEPS[method];
  const at = rank(method, o.state);
  const label =
    o.state === "HELD" ? "For the interval" :
    o.state === "CANCELLED" ? "Cancelled and refunded" :
    o.state === "EXPIRED" ? "Not paid" :
    o.state === "PENDING_PAYMENT" ? "Waiting for payment" :
    steps[at]?.[1] ?? o.state;
  const eta = readyIn(o, now);
  const history = o.steps.filter((s) => STEP_NAMES[s.action]);
  return (
    <li className={`oa-part state-${o.state.toLowerCase()}`}>
      <div className="oa-part-head">
        <strong>{o.store}</strong>
        <span>{label}{eta && <small> · {eta}</small>}</span>
      </div>
      {at >= 0 && (
        <div className="oa-progress" role="progressbar" aria-label={`${o.store} progress`} aria-valuemin={1} aria-valuemax={steps.length} aria-valuenow={at + 1} aria-valuetext={label}>
          {steps.map(([s], i) => <i key={s} className={i <= at ? "on" : undefined} />)}
        </div>
      )}
      <p>{o.items.map((i) => `${i.qty}× ${i.name}${i.options.length ? ` (${i.options.map((x) => x.name).join(", ")})` : ""}`).join(", ")}</p>
      {history.length > 0 && (
        <ol className="oa-steps" aria-label={`${o.store} timeline`}>
          {history.map((s) => <li key={s.action + s.at}>{STEP_NAMES[s.action]} <time dateTime={s.at}>{clock(s.at)}</time></li>)}
        </ol>
      )}
    </li>
  );
}

/** Itemised bill. Each counter can be its own seller, so tax details are listed per counter. */
function Bill({ b }: { b: Basket }) {
  const tax = b.orders.reduce((n, o) => n + o.items.reduce((m, i) => m + i.tax_paise, 0), 0);
  const refunds = b.orders.flatMap((o) => o.refunds);
  return (
    <details className="oa-bill">
      <summary><span>Bill</span><span>{rupees(b.total)}</span></summary>
      {b.orders.map((o) => (
        <section key={o.id}>
          <h3>{o.seller.name ?? o.store} <small>#{o.code}</small></h3>
          <ul>
            {o.items.map((i, n) => (
              <li key={n}><span>{i.qty}× {i.name}{i.options.length > 0 && <small>{i.options.map((x) => x.name).join(" · ")}</small>}</span><span>{rupees(i.qty * i.price)}</span></li>
            ))}
          </ul>
          {(o.seller.gstin || o.seller.fssai) && <p className="oa-fineprint">{[o.seller.gstin && `GSTIN ${o.seller.gstin}`, o.seller.fssai && `FSSAI ${o.seller.fssai}`].filter(Boolean).join(" · ")}</p>}
        </section>
      ))}
      <dl className="oa-totals">
        {b.discount > 0 && <>
          <div><dt>Items</dt><dd>{rupees(b.subtotal)}</dd></div>
          <div className="oa-saving"><dt>{b.offer ?? "Offer"}{b.offer_code ? ` (${b.offer_code})` : ""}</dt><dd>−{rupees(b.discount)}</dd></div>
        </>}
        {tax > 0 && <div><dt>GST included</dt><dd>{rupees(tax)}</dd></div>}
        <div className="oa-total"><dt>{b.paid ? "Paid" : "To pay"}</dt><dd>{rupees(b.total)}</dd></div>
        {refunds.map((r, i) => <div key={i} className="oa-saving"><dt>Refund{r.status === "settled" ? "" : " (in progress)"}</dt><dd>−{rupees(r.amount)}</dd></div>)}
      </dl>
      <button type="button" className="oa-link" onClick={() => window.print()}>Print bill</button>
    </details>
  );
}

function Report({ b, onDone }: { b: Basket; onDone: (m: string) => void }) {
  const [open, setOpen] = useState(false);
  if (!open) return <button type="button" className="oa-btn ghost" onClick={() => setOpen(true)}>Report a problem</button>;
  return (
    <form className="oa-report" onSubmit={async (e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      try {
        await api(`/baskets/${b.id}/issues`, "POST", { order: f.get("order"), reason: f.get("reason") });
        onDone("The counter received your report.");
        setOpen(false);
      } catch (err) { onDone((err as Error).message); }
    }}>
      {b.orders.length > 1 && (
        <label>Which counter?<select name="order">{b.orders.map((o) => <option key={o.id} value={o.id}>{o.store}</option>)}</select></label>
      )}
      {b.orders.length === 1 && <input type="hidden" name="order" value={b.orders[0].id} />}
      <label>What happened?<input name="reason" required maxLength={180} placeholder="e.g. My drink was missing" /></label>
      <div className="oa-row"><button type="submit" className="oa-btn primary">Send</button><button type="button" className="oa-link" onClick={() => setOpen(false)}>Cancel</button></div>
    </form>
  );
}
