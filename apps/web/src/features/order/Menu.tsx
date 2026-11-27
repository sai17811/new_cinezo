/**
 * The seat menu: every counter in the theatre in one list, grouped by what it is
 * (popcorn, drinks…), not by which counter makes it. Simple items add with one tap;
 * items with sizes or add-ons open a sheet. One cart, one payment.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../shared/api";
import Challenge from "../../shared/Challenge";
import { lastOrder, rememberOrder, useCart } from "./cart";
import {
  fromPrice, lineKey, MAX_QTY, type MenuItem, optionNames, type Quote, rupees, type SeatMenu, seatParts, sectionRank, unitPrice,
} from "./model";
import { cancelDrops, fadeOut, goldenDrop, riseBar } from "./goldenDrop";
import { Header } from "./Header";
import { Sheet, Stepper } from "./Sheet";
import { Tile, VegMark } from "./Tile";

type Placed = { id: string; collection?: string };
/** The cart as the API takes it, leaving out items that have since sold out. */
function cartItems(lines: ReturnType<typeof useCart>["lines"], byId: Map<string, MenuItem>) {
  return lines
    .filter((l) => byId.get(l.id) && !byId.get(l.id)?.sold_out)
    .map(({ id, qty, options }) => ({ id, qty, options: options.length ? options : undefined }));
}
/** Price of the cart with the best offer (and a promo code, if one is applied). Shared by the bar and the cart. */
function useQuote(tag: string, items: ReturnType<typeof cartItems>, code: string) {
  return useQuery({
    queryKey: ["basket-quote", tag, JSON.stringify(items), code],
    queryFn: () => api<Quote>("/baskets/quote", "POST", { seatTag: tag, items, promoCode: code || undefined }),
    enabled: items.length > 0,
    retry: false,
  });
}
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-");

export default function Menu({
  tag, menu, local, siteKey, trackedId, onPlaced, onTrack, refetch,
}: {
  tag: string; menu: SeatMenu; local: boolean; siteKey: string | null; trackedId: string | null;
  onPlaced: (placed: Placed) => void; onTrack: () => void; refetch: () => void;
}) {
  const cart = useCart(tag);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<MenuItem | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const byId = useMemo(() => new Map(menu.items.map((i) => [i.id, i])), [menu.items]);
  const seat = seatParts(menu.seat.label);

  const allSections = useMemo(
    () => [...new Set(menu.items.map((i) => i.category))].sort((a, b) => sectionRank(a) - sectionRank(b) || a.localeCompare(b)),
    [menu.items],
  );
  const sections = useMemo(() => {
    const q = query.trim().toLowerCase();
    const shown = q
      ? menu.items.filter((i) => `${i.name} ${i.description} ${i.category}`.toLowerCase().includes(q))
      : menu.items;
    const groups = new Map<string, MenuItem[]>();
    for (const i of shown) groups.set(i.category, [...(groups.get(i.category) ?? []), i]);
    // Sold-out items stay visible, at the end of their section.
    return [...groups.entries()]
      .sort(([a], [b]) => sectionRank(a) - sectionRank(b) || a.localeCompare(b))
      .map(([name, items]) => ({ name, items: [...items].sort((a, b) => Number(a.sold_out) - Number(b.sold_out)) }));
  }, [menu.items, query]);

  const popular = menu.popular.map((id) => byId.get(id)).filter((i): i is MenuItem => !!i && !i.sold_out);
  const again = useMemo(() => {
    const last = lastOrder();
    if (!last || last.theatre !== menu.theatre) return null;
    const lines = last.lines.filter((l) => {
      const item = byId.get(l.id);
      return item && !item.sold_out && l.options.every((o) => item.options.some((x) => x.id === o));
    });
    if (!lines.length) return null;
    const total = lines.reduce((n, l) => n + unitPrice(byId.get(l.id) as MenuItem, l.options) * l.qty, 0);
    return { lines, total };
  }, [byId, menu.theatre]);

  const count = cart.lines.reduce((n, l) => n + l.qty, 0);
  const [code, setCode] = useState("");
  const quote = useQuote(tag, cartItems(cart.lines, byId), code);
  const estimate = cart.lines.reduce((n, l) => n + (byId.has(l.id) ? unitPrice(byId.get(l.id) as MenuItem, l.options) * l.qty : 0), 0);
  const inCart = (id: string) => cart.lines.filter((l) => l.id === id).reduce((n, l) => n + l.qty, 0);
  // What a screen reader hears after an add (the drop itself is visual only).
  const [added, setAdded] = useState("");
  /** Start the drop first (it only reads positions), then update the cart straight away. */
  const dropIn = (item: MenuItem, from: HTMLImageElement | null) => {
    goldenDrop(from);
    setAdded(item.name);
  };
  const quickAdd = (item: MenuItem, from: HTMLImageElement | null) => {
    if (item.options.length) return setOpen(item);
    dropIn(item, from);
    cart.add(item.id, []);
  };
  const step = (item: MenuItem, delta: number, from: HTMLImageElement | null) => {
    if (delta > 0 && inCart(item.id) < MAX_QTY) dropIn(item, from);
    cart.change(lineKey(item.id, []), delta);
  };
  const openCart = () => {
    cancelDrops();
    setCartOpen(true);
  };
  useEffect(() => cancelDrops, []);

  const [active, setActive] = useState("");
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const seen = new IntersectionObserver(
      (entries) => {
        const hit = entries.find((e) => e.isIntersecting);
        if (hit) setActive(hit.target.id);
      },
      { rootMargin: "-35% 0px -60% 0px" },
    );
    for (const el of document.querySelectorAll(".oa-section")) seen.observe(el);
    return () => seen.disconnect();
  }, [sections]);
  useEffect(() => {
    nav.current?.querySelector<HTMLElement>(`[data-target="${active}"]`)?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [active]);

  if (!menu.ordering || !menu.stores.length)
    return (
      <div className="oa">
        <Header eyebrow="Ordering at" title={menu.theatre} seat={seat.seat} note={seat.screen} />
        <div className="oa-empty">
          <h1>Ordering isn't open right now</h1>
          <p>The counters at {menu.theatre} aren't taking orders from seats at the moment. You can still buy at the counter.</p>
        </div>
      </div>
    );

  return (
    <div className="oa">
      <Header eyebrow="Ordering at" title={menu.theatre} seat={seat.seat} note={seat.screen} />
      {menu.offers.length > 0 && (
        <ul className="oa-offers" aria-label="Offers">
          {menu.offers.map((o) => (
            <li key={o.id}>
              <b>{o.name}</b> {o.text}
              {o.store_id && <span> · {menu.stores.find((s) => s.id === o.store_id)?.name}</span>}
            </li>
          ))}
        </ul>
      )}
      <label className="oa-search">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10.5 18a7.5 7.5 0 1 1 0-15 7.5 7.5 0 0 1 0 15zM16 16l5 5" /></svg>
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search the menu" aria-label="Search the menu" />
      </label>

      {!query && again && (
        <section className="oa-again" aria-label="Order again">
          <div>
            <h2>Order again</h2>
            <p>{again.lines.map((l) => `${l.qty}× ${byId.get(l.id)?.name}`).join(", ")}</p>
          </div>
          <button type="button" className="oa-btn ghost" onClick={() => { for (const l of again.lines) cart.add(l.id, l.options, l.qty); }}>
            Add · {rupees(again.total)}
          </button>
        </section>
      )}

      {!query && popular.length > 0 && (
        <section className="oa-rail" aria-labelledby="oa-popular">
          <h2 id="oa-popular">Most ordered here this week</h2>
          <div className="oa-rail-row">
            {popular.map((item) => (
              <article key={item.id} className="oa-card">
                <button type="button" className="oa-card-main" onClick={() => setOpen(item)}>
                  <Tile name={item.name} category={item.category} image={item.image_key} size="md" />
                  <span className="oa-card-name">{item.name}</span>
                  <span className="oa-price">{item.options.some((o) => o.kind === "size") ? "from " : ""}{rupees(fromPrice(item))}</span>
                </button>
                <AddButton item={item} qty={inCart(item.id)} onAdd={(from) => quickAdd(item, from)} onChange={(d, from) => step(item, d, from)} />
              </article>
            ))}
          </div>
        </section>
      )}

      {!query && sections.length > 1 && (
        <nav className="oa-cats" aria-label="Menu sections" ref={nav}>
          {sections.map((s) => (
            <a key={s.name} href={`#sec-${slug(s.name)}`} data-target={`sec-${slug(s.name)}`} aria-current={active === `sec-${slug(s.name)}` ? "true" : undefined}>
              {s.name}
            </a>
          ))}
        </nav>
      )}

      {sections.map((s) => (
        <section key={s.name} id={`sec-${slug(s.name)}`} className="oa-section" aria-labelledby={`h-${slug(s.name)}`}>
          <h2 id={`h-${slug(s.name)}`}>{s.name}</h2>
          {s.items.map((item) => (
            <article key={item.id} className={`oa-item${item.sold_out ? " is-out" : ""}`}>
              <button type="button" className="oa-item-main" onClick={() => setOpen(item)} disabled={item.sold_out}>
                <Tile name={item.name} category={item.category} image={item.image_key} />
                <span className="oa-item-text">
                  <span className="oa-item-name"><VegMark veg={item.veg} />{item.name}</span>
                  {item.description && <span className="oa-item-desc">{item.description}</span>}
                  <span className="oa-item-meta">
                    <span className="oa-price">{item.options.some((o) => o.kind === "size") ? "from " : ""}{rupees(fromPrice(item))}</span>
                    {item.left !== null && !item.sold_out && <span className="oa-left">{item.left} left</span>}
                  </span>
                </span>
              </button>
              {item.sold_out ? <span className="oa-soldout">Sold out</span> : <AddButton item={item} qty={inCart(item.id)} onAdd={(from) => quickAdd(item, from)} onChange={(d, from) => step(item, d, from)} />}
            </article>
          ))}
        </section>
      ))}
      {query && sections.length === 0 && (
        <div className="oa-noresults" role="status">
          <p className="oa-muted">Nothing on the menu matches “{query}”. Try a shorter word, or open a section:</p>
          <div>
            {allSections.map((name) => (
              <button key={name} type="button" onClick={() => {
                setQuery("");
                // After the full menu renders again, jump to the section.
                setTimeout(() => document.getElementById(`sec-${slug(name)}`)?.scrollIntoView(), 0);
              }}>{name}</button>
            ))}
          </div>
        </div>
      )}
      <p className="oa-fineprint">Prices include GST. You pay {menu.theatre} directly. Ordering by Cinezo.</p>

      <p className="oa-sr" role="status" aria-live="polite">
        {added && count > 0 ? `${added} added. Your order: ${count} item${count === 1 ? "" : "s"}, ${rupees(quote.data?.total ?? estimate)}.` : ""}
      </p>
      {count > 0 ? (
        <CartBar onOpen={openCart}>
          <span>View order · {count} item{count === 1 ? "" : "s"}</span>
          {/* After offers, so the bar never shows a different amount from the cart. The drop lands on this price. */}
          {quote.data && !quote.isPlaceholderData && quote.data.discount > 0 ? (
            <span className="oa-bar-price" data-drop-target><s>{rupees(quote.data.subtotal)}</s>{rupees(quote.data.total)}</span>
          ) : (
            <span data-drop-target>{rupees(quote.data?.total ?? estimate)}</span>
          )}
        </CartBar>
      ) : trackedId ? (
        <div className="oa-bar">
          <button type="button" className="oa-btn ghost wide" onClick={onTrack}><span>Your current order</span><span>Track →</span></button>
        </div>
      ) : null}

      {open && (
        <ItemSheet
          item={open}
          store={menu.stores.find((s) => s.id === open.store_id)?.name}
          onClose={() => setOpen(null)}
          onAdd={(options, qty) => {
            // The picture lifts out of the sheet while the sheet fades away.
            dropIn(open, document.querySelector<HTMLImageElement>(".oa-sheet .oa-detail .oa-tile img"));
            fadeOut(document.querySelector(".oa-layer"));
            cart.add(open.id, options, qty);
            setOpen(null);
          }}
        />
      )}
      {cartOpen && (
        <CartSheet
          tag={tag} menu={menu} byId={byId} cart={cart} local={local} siteKey={siteKey} code={code} setCode={setCode}
          onClose={() => setCartOpen(false)} refetch={refetch}
          onPlaced={(placed) => { rememberOrder({ theatre: menu.theatre, lines: cart.lines }); cart.clear(); setCartOpen(false); onPlaced(placed); }}
        />
      )}
    </div>
  );
}


/** The "View order" bar. When the first item's drop is on its way, it rises to meet it. */
function CartBar({ onOpen, children }: { onOpen: () => void; children: React.ReactNode }) {
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => riseBar(bar.current), []);
  return (
    <div className="oa-bar" ref={bar}>
      <button type="button" className="oa-btn primary wide" onClick={onOpen}>{children}</button>
    </div>
  );
}

/** "Add", or a stepper once a plain item is in the cart. Items with options always reopen the sheet. */
function AddButton({ item, qty, onAdd, onChange }: {
  item: MenuItem; qty: number; onAdd: (from: HTMLImageElement | null) => void; onChange: (d: number, from: HTMLImageElement | null) => void;
}) {
  // The item's picture, for the drop: in the same card or row as this button.
  const slot = useRef<HTMLSpanElement>(null);
  const picture = () => slot.current?.closest("article")?.querySelector<HTMLImageElement>(".oa-tile img") ?? null;
  return (
    <span className="oa-add-slot" ref={slot}>
      {qty && !item.options.length ? (
        <Stepper qty={qty} max={MAX_QTY} label={item.name} onChange={(d) => onChange(d, picture())} />
      ) : (
        <button type="button" className="oa-add" aria-label={`Add ${item.name}`} onClick={() => onAdd(picture())}>
          {qty ? `${qty} added` : "Add"}
        </button>
      )}
    </span>
  );
}

function ItemSheet({ item, store, onClose, onAdd }: { item: MenuItem; store?: string; onClose: () => void; onAdd: (options: string[], qty: number) => void }) {
  const sizes = item.options.filter((o) => o.kind === "size");
  const addons = item.options.filter((o) => o.kind === "addon");
  const [size, setSize] = useState(sizes[0]?.id ?? "");
  const [extras, setExtras] = useState<string[]>([]);
  const [qty, setQty] = useState(1);
  const chosen = [...(size ? [size] : []), ...extras];
  const each = unitPrice(item, chosen);
  return (
    <Sheet
      label={item.name}
      onClose={onClose}
      footer={
        <div className="oa-sheet-actions">
          <Stepper qty={qty} max={MAX_QTY} label={item.name} onChange={(d) => setQty((q) => Math.max(1, Math.min(MAX_QTY, q + d)))} />
          <button type="button" className="oa-btn primary grow" onClick={() => onAdd(chosen, qty)}>
            <span>Add to order</span><span>{rupees(each * qty)}</span>
          </button>
        </div>
      }
    >
      <div className="oa-detail">
        <Tile name={item.name} category={item.category} image={item.image_key} size="lg" />
        <div>
          <h2><VegMark veg={item.veg} />{item.name}</h2>
          {item.description && <p>{item.description}</p>}
          {store && <p className="oa-muted">Made at {store}</p>}
        </div>
      </div>
      {sizes.length > 0 && (
        <fieldset className="oa-choices">
          <legend>Size</legend>
          {sizes.map((o) => (
            <label key={o.id} className="oa-choice">
              <input type="radio" name="size" checked={size === o.id} onChange={() => setSize(o.id)} />
              <span>{o.name}</span>
              <span className="oa-price">{rupees(item.price + o.price_delta)}</span>
            </label>
          ))}
        </fieldset>
      )}
      {addons.length > 0 && (
        <fieldset className="oa-choices">
          <legend>Add-ons <span className="oa-muted">optional</span></legend>
          {addons.map((o) => (
            <label key={o.id} className="oa-choice">
              <input type="checkbox" checked={extras.includes(o.id)} onChange={(e) => setExtras((x) => (e.target.checked ? [...x, o.id] : x.filter((id) => id !== o.id)))} />
              <span>{o.name}</span>
              <span className="oa-price">{o.price_delta ? `+${rupees(o.price_delta)}` : "Free"}</span>
            </label>
          ))}
        </fieldset>
      )}
    </Sheet>
  );
}

function CartSheet({
  tag, menu, byId, cart, local, siteKey, code, setCode, onClose, onPlaced, refetch,
}: {
  tag: string; menu: SeatMenu; byId: Map<string, MenuItem>; cart: ReturnType<typeof useCart>; local: boolean; siteKey: string | null;
  code: string; setCode: (code: string) => void; onClose: () => void; onPlaced: (p: Placed) => void; refetch: () => void;
}) {
  const [when, setWhen] = useState<"now" | "interval">("now");
  const [promo, setPromo] = useState(code);
  const [promoMsg, setPromoMsg] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState("");

  const gone = cart.lines.filter((l) => !byId.get(l.id) || byId.get(l.id)?.sold_out);
  const live = cart.lines.filter((l) => !gone.includes(l));
  const stores = [...new Set(live.map((l) => byId.get(l.id)?.store_id))].map((id) => menu.stores.find((s) => s.id === id)).filter((s) => !!s);
  const seatOk = stores.every((s) => s.seat_delivery);
  const pickupOk = stores.every((s) => s.pickup);
  const [chosenMethod, setMethod] = useState<"seat" | "pickup">("seat");
  const method = seatOk && (chosenMethod === "seat" || !pickupOk) ? "seat" : "pickup";
  const minutes = Math.max(...stores.map((s) => s.ready_minutes), 0);
  const seat = seatParts(menu.seat.label);

  const items = cartItems(live, byId);
  const quote = useQuote(tag, items, code);
  useEffect(() => {
    if (!quote.error) return;
    if (code) {
      // A code that can't be used is dropped, so the cart falls back to automatic offers.
      setPromoMsg(quote.error.message);
      setCode("");
    } else {
      setError(quote.error.message);
      refetch();
    }
  }, [quote.error, code, setCode, refetch]);

  async function pay() {
    if (!quote.data) return;
    setBusy(true);
    setError("");
    try {
      const body = { seatTag: tag, method, deliverAt: when, expectedTotal: quote.data.total, promoCode: code || undefined, items };
      const text = JSON.stringify(body);
      let intent = JSON.parse(sessionStorage.getItem("cz-intent") ?? "null") as { body: string; key: string } | null;
      if (intent?.body !== text) {
        intent = { body: text, key: crypto.randomUUID() };
        sessionStorage.setItem("cz-intent", JSON.stringify(intent));
      }
      const placed = await api<Placed>("/baskets", "POST", body, { "idempotency-key": intent.key, "x-checkout-verification": challenge });
      sessionStorage.removeItem("cz-intent");
      onPlaced(placed);
    } catch (e) {
      setError((e as Error).message);
      refetch();
    } finally {
      setBusy(false);
    }
  }

  const canPay = live.length > 0 && !gone.length && (seatOk || pickupOk) && !!quote.data && !quote.isFetching && (!siteKey || !!challenge);
  return (
    <Sheet
      label="Your order"
      onClose={onClose}
      footer={
        <>
          {error && <p className="oa-error" role="alert">{error}</p>}
          {siteKey && <Challenge siteKey={siteKey} done={setChallenge} />}
          <button type="button" className="oa-btn primary wide" disabled={!canPay || busy} onClick={pay}>
            <span>{busy ? "Placing your order…" : local ? "Place order" : "Pay"}</span>
            <span>{quote.data ? rupees(quote.data.total) : "…"}</span>
          </button>
          <p className="oa-fineprint">{local ? "Local preview: no real money moves." : `Paid to ${menu.theatre} through Razorpay.`}</p>
        </>
      }
    >
      <h2 className="oa-sheet-title">Your order</h2>
      <ul className="oa-lines">
        {cart.lines.map((l) => {
          const item = byId.get(l.id);
          const out = gone.includes(l);
          return (
            <li key={l.key} className={out ? "is-out" : undefined}>
              <span className="oa-line-name">
                {item?.name ?? "Item no longer on the menu"}
                {optionNames(item, l.options).length > 0 && <small>{optionNames(item, l.options).join(" · ")}</small>}
                {out && <small className="oa-error">Sold out. Remove it to continue.</small>}
              </span>
              {out ? (
                <button type="button" className="oa-link" onClick={() => cart.remove(l.key)}>Remove</button>
              ) : (
                <>
                  <Stepper qty={l.qty} max={MAX_QTY} label={item?.name ?? "item"} onChange={(d) => cart.change(l.key, d)} />
                  <span className="oa-price">{item ? rupees(unitPrice(item, l.options) * l.qty) : ""}</span>
                </>
              )}
            </li>
          );
        })}
      </ul>

      <fieldset className="oa-segment">
        <legend>When</legend>
        <label><input type="radio" name="when" checked={when === "now"} onChange={() => setWhen("now")} /><span>Now<small>Ready in about {minutes || 10} min</small></span></label>
        <label><input type="radio" name="when" checked={when === "interval"} onChange={() => setWhen("interval")} /><span>At the interval<small>Made when it starts</small></span></label>
      </fieldset>

      {seatOk || pickupOk ? (
        <fieldset className="oa-segment">
          <legend>Where</legend>
          <label className={seatOk ? undefined : "is-off"}>
            <input type="radio" name="where" disabled={!seatOk} checked={method === "seat"} onChange={() => setMethod("seat")} />
            <span>To my seat<small>{seatOk ? `${seat.seat}${seat.screen ? `, ${seat.screen}` : ""}` : "Not available for these items"}</small></span>
          </label>
          <label className={pickupOk ? undefined : "is-off"}>
            <input type="radio" name="where" disabled={!pickupOk} checked={method === "pickup"} onChange={() => setMethod("pickup")} />
            <span>I'll collect<small>{pickupOk ? (stores.length > 1 ? `From ${stores.length} counters, one code` : `From ${stores[0]?.name ?? "the counter"}`) : "Not available for these items"}</small></span>
          </label>
        </fieldset>
      ) : (
        <p className="oa-error" role="alert">
          {stores.filter((s) => !s.seat_delivery).map((s) => s.name).join(", ")} only does pickup and {stores.filter((s) => !s.pickup).map((s) => s.name).join(", ")} only delivers to seats. Remove items from one of them to continue.
        </p>
      )}

      <details className="oa-promo" open={!!code || !!promoMsg}>
        <summary>{code ? `Code ${code}` : "Have a promo code?"}</summary>
        <form onSubmit={(e) => { e.preventDefault(); setPromoMsg(""); setCode(promo.trim().toUpperCase().replace(/\s+/g, "")); }}>
          <input value={promo} onChange={(e) => setPromo(e.target.value)} maxLength={20} autoComplete="off" aria-label="Promo code" placeholder="Enter code" />
          {code ? (
            <button type="button" className="oa-btn ghost" onClick={() => { setCode(""); setPromo(""); setPromoMsg(""); }}>Remove</button>
          ) : (
            <button type="submit" className="oa-btn ghost" disabled={!promo.trim()}>Apply</button>
          )}
        </form>
        {promoMsg && <p className="oa-error" role="alert">{promoMsg}</p>}
        {!promoMsg && code && quote.data?.offer && quote.data.offer.code !== code && (
          <p className="oa-muted" role="status">{quote.data.offer.name} saves you more, so it's applied instead.</p>
        )}
      </details>

      <dl className="oa-totals">
        <div><dt>Items</dt><dd>{quote.data ? rupees(quote.data.subtotal) : "…"}</dd></div>
        {quote.data?.offer && quote.data.discount > 0 && (
          <div className="oa-saving"><dt>{quote.data.offer.name}{quote.data.offer.code ? ` (${quote.data.offer.code})` : ""}</dt><dd>−{rupees(quote.data.discount)}</dd></div>
        )}
        <div className="oa-total"><dt>Total</dt><dd>{quote.data ? rupees(quote.data.total) : "…"}</dd></div>
      </dl>
    </Sheet>
  );
}

