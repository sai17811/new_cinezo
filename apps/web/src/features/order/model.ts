/** Shapes returned by the seat menu and cart API, and the cart kept in the browser. */
export type Option = { id: string; kind: "size" | "addon"; name: string; price_delta: number };
export type MenuItem = {
  id: string;
  store_id: string;
  name: string;
  price: number;
  category: string;
  image_key: string | null;
  description: string;
  veg: boolean;
  sold_out: boolean;
  left: number | null;
  options: Option[];
};
export type Store = { id: string; name: string; pickup: boolean; seat_delivery: boolean; ready_minutes: number };
export type Offer = { id: string; name: string; store_id: string | null; ends: string | null; text: string };
export type SeatMenu = {
  theatre: string;
  seat: { label: string; closes: string };
  ordering: boolean;
  stores: Store[];
  items: MenuItem[];
  popular: string[];
  offers: Offer[];
};
export type Line = { key: string; id: string; qty: number; options: string[] };
export type Quote = {
  subtotal: number;
  discount: number;
  total: number;
  counters: { store: string; name: string; subtotal: number }[];
  offer: { name: string; code: string | null; text: string } | null;
};
export type BasketOrder = {
  id: string;
  code: string;
  state: string;
  version: number;
  total: number;
  subtotal: number;
  discount: number;
  store: string;
  store_id: string;
  created: string;
  ready_minutes: number;
  steps: { action: string; at: string }[];
  seller: { name?: string; gstin?: string; fssai?: string };
  items: { name: string; qty: number; price: number; tax_bps: number; tax_paise: number; options: { kind: string; name: string }[] }[];
  refunds: { amount: number; status: string }[];
};
export type Basket = {
  id: string;
  method: "seat" | "pickup";
  deliver_at: "now" | "interval";
  subtotal: number;
  discount: number;
  total: number;
  created: string;
  seat: string;
  theatre: string;
  offer: string | null;
  offer_code: string | null;
  paid: boolean;
  orders: BasketOrder[];
};

export const MAX_QTY = 10;
export const rupees = (paise: number) =>
  `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

export const lineKey = (id: string, options: string[]) => `${id}:${[...options].sort().join(",")}`;

/** The size a customer gets when they don't choose one: the first listed. */
export const defaultSize = (item: MenuItem) => item.options.find((o) => o.kind === "size");

/** Price of one unit with the chosen options (the default size when none is chosen). */
export function unitPrice(item: MenuItem, chosen: string[]) {
  const picked = item.options.filter((o) => chosen.includes(o.id));
  const size = picked.some((o) => o.kind === "size") ? [] : [defaultSize(item)].filter(Boolean);
  return item.price + [...picked, ...size].reduce((n, o) => n + (o?.price_delta ?? 0), 0);
}

/** Lowest price the item can be bought for, for "from ₹X" on items with sizes. */
export function fromPrice(item: MenuItem) {
  const sizes = item.options.filter((o) => o.kind === "size");
  return item.price + (sizes.length ? Math.min(...sizes.map((s) => s.price_delta)) : 0);
}

export const optionNames = (item: MenuItem | undefined, chosen: string[]) =>
  item ? item.options.filter((o) => chosen.includes(o.id)).map((o) => o.name) : [];

/** Seats are labelled "<screen> · <seat>", e.g. "Screen 2 · F12". */
export function seatParts(label: string) {
  const [screen, seat] = label.split(" · ");
  return seat ? { screen, seat } : { screen: "", seat: label };
}

/** Display order of menu sections; anything else follows alphabetically. */
const SECTION_ORDER = ["Combos", "Popcorn", "Snacks", "Meals", "Beverages", "Coffee", "Dessert", "Desserts"];
export const sectionRank = (c: string) => {
  const i = SECTION_ORDER.indexOf(c);
  return i === -1 ? SECTION_ORDER.length : i;
};
