/**
 * Theatre offers. An order gets at most one offer: the best one it qualifies for,
 * either applied automatically or unlocked with a promo code. Used by checkout
 * (inside its transaction, with the offer rows locked) and by the cart preview.
 */
import type { PoolClient } from "pg";
import { Problem } from "./commerce";

type Query = Pick<PoolClient, "query">;
export type Offer = {
  id: string;
  name: string;
  code: string | null;
  kind: "percent" | "flat";
  value: number;
  max_discount: number | null;
  min_order: number;
  store_id: string | null;
  ends: string | null;
  usage_limit: number | null;
  used: number;
};
export type Applied = { offer: Offer; discount: number };

/**
 * Orders that hold an offer: paid or awaiting payment. Expired and cancelled orders give their use back.
 * A theatre-wide cart counts once, however many counters it was split across.
 */
const usedSql =
  "(select count(distinct coalesce(o.basket_id,o.id)) from orders o where o.promotion_id=p.id and o.state not in ('EXPIRED','CANCELLED'))::int";
const liveSql = "p.active and p.starts<=now() and (p.ends is null or p.ends>now())";
const columns = `p.id,p.name,p.code,p.kind,p.value,p.max_discount,p.min_order,p.store_id,p.ends,p.usage_limit,${usedSql} as used`;

export const normaliseCode = (code?: string | null) => (code ?? "").trim().toUpperCase().replace(/\s+/g, "");

/** Discount in paise for a subtotal. The customer always pays at least ₹1. */
export function discountFor(offer: Pick<Offer, "kind" | "value" | "max_discount" | "min_order">, subtotal: number) {
  if (subtotal < offer.min_order) return 0;
  let discount = offer.kind === "percent" ? Math.floor((subtotal * offer.value) / 100) : offer.value;
  if (offer.max_discount) discount = Math.min(discount, offer.max_discount);
  return Math.max(0, Math.min(discount, subtotal - 100));
}

/** Short customer-facing description, e.g. "20% off (up to ₹100) on orders over ₹300". */
export function describeOffer(o: Pick<Offer, "kind" | "value" | "max_discount" | "min_order">) {
  const rupees = (p: number) => "₹" + (p / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 });
  const amount = o.kind === "percent" ? `${o.value}% off` : `${rupees(o.value)} off`;
  const cap = o.kind === "percent" && o.max_discount ? ` (up to ${rupees(o.max_discount)})` : "";
  const min = o.min_order ? ` on orders over ${rupees(o.min_order)}` : "";
  return amount + cap + min;
}

/** Automatic offers a customer at this store can see right now (codes stay hidden). */
export async function visibleOffers(q: Query, theatre: string, store: string) {
  const rows = await q.query(
    `select ${columns} from promotions p where p.theatre_id=$1 and (p.store_id is null or p.store_id=$2) and p.code is null and ${liveSql}`,
    [theatre, store],
  );
  return (rows.rows as Offer[]).filter((o) => o.usage_limit === null || o.used < o.usage_limit);
}

/**
 * The best offer for this order, or null. A promo code that can't be used is an
 * error with a specific reason, so the customer is never charged an unexpected amount.
 */
export async function pickOffer(
  q: Query,
  input: { theatre: string; store: string; subtotal: number; code?: string | null },
  lock = false,
): Promise<Applied | null> {
  return pickBasketOffer(q, { theatre: input.theatre, groups: [{ store: input.store, subtotal: input.subtotal }], code: input.code }, lock);
}

/**
 * The best offer for a cart that may span several counters. A theatre-wide offer
 * applies to the whole cart; a counter's own offer applies to that counter's items only.
 * `store` on the result says which counter's items the discount comes off (null: all).
 */
export async function pickBasketOffer(
  q: Query,
  input: { theatre: string; groups: { store: string; subtotal: number }[]; code?: string | null },
  lock = false,
): Promise<(Applied & { store: string | null }) | null> {
  const code = normaliseCode(input.code);
  const stores = input.groups.map((g) => g.store);
  const whole = input.groups.reduce((n, g) => n + g.subtotal, 0);
  const eligible = (o: Offer) => (o.store_id ? (input.groups.find((g) => g.store === o.store_id)?.subtotal ?? 0) : whole);
  const candidates = (
    await q.query(
      `select ${columns} from promotions p where p.theatre_id=$1 and (p.store_id is null or p.store_id=any($2::uuid[]))
         and ${liveSql} and (p.code is null or p.code=$3) order by p.created${lock ? " for update of p" : ""}`,
      [input.theatre, stores, code || null],
    )
  ).rows as Offer[];
  const usable = candidates.filter((o) => o.usage_limit === null || o.used < o.usage_limit);

  if (code) {
    const coded = usable.find((o) => o.code === code);
    if (!coded) throw new Problem(409, await codeProblem(q, input.theatre, stores, code));
    const short = coded.min_order - eligible(coded);
    if (short > 0) throw new Problem(409, `Add ₹${Math.ceil(short / 100)} more${coded.store_id && input.groups.length > 1 ? " from that counter" : ""} to use ${code}.`);
  }
  let best: (Applied & { store: string | null }) | null = null;
  for (const offer of usable) {
    const discount = discountFor(offer, eligible(offer));
    // On a tie the entered code wins, so the customer sees the code they typed applied.
    if (discount > 0 && (!best || discount > best.discount || (discount === best.discount && offer.code === code && code)))
      best = { offer, discount, store: offer.store_id };
  }
  return best;
}

async function codeProblem(q: Query, theatre: string, stores: string[], code: string) {
  const o = (
    await q.query(
      `select p.store_id,p.active,p.starts>now() as early,p.ends<=now() as ended,p.usage_limit,${usedSql} as used
       from promotions p where p.theatre_id=$1 and p.code=$2`,
      [theatre, code],
    )
  ).rows[0];
  if (!o) return `${code} isn't a valid promo code here.`;
  if (o.store_id && !stores.includes(o.store_id)) return `${code} works at a different counter in this theatre.`;
  if (o.early) return `${code} isn't active yet.`;
  if (!o.active || o.ended) return `${code} has expired.`;
  if (o.usage_limit !== null && o.used >= o.usage_limit) return `${code} has been fully used.`;
  return `${code} can't be used on this order.`;
}

/** Split a discount across lines in proportion to their value; the last line takes the rounding. */
export function allocate(lines: number[], discount: number) {
  const subtotal = lines.reduce((a, b) => a + b, 0);
  let left = discount;
  return lines.map((amount, i) => {
    if (i === lines.length - 1) return left;
    const share = subtotal ? Math.floor((discount * amount) / subtotal) : 0;
    left -= share;
    return share;
  });
}

/**
 * Like `allocate`, but every line keeps at least one paisa to pay: shares are rounded
 * down and the leftover paise go to the lines with the most room. Used for carts split
 * across counters, where each counter's order must still have something to charge.
 */
export function allocateFair(lines: number[], discount: number) {
  const subtotal = lines.reduce((a, b) => a + b, 0);
  if (discount >= subtotal) throw Error("Discount exceeds subtotal");
  const shares = lines.map((amount) => (subtotal ? Math.floor((discount * amount) / subtotal) : 0));
  let left = discount - shares.reduce((a, b) => a + b, 0);
  while (left > 0) {
    let pick = 0;
    for (let i = 1; i < lines.length; i++) if (lines[i] - shares[i] > lines[pick] - shares[pick]) pick = i;
    shares[pick] += 1;
    left -= 1;
  }
  return shares;
}
