/**
 * The cart lives in sessionStorage so a refresh or a trip to the payment page doesn't
 * lose it. It is tied to the seat link it was filled from. The last paid cart is kept in
 * localStorage (items only) for "Order again".
 */
import { useCallback, useEffect, useState } from "react";
import { type Line, lineKey, MAX_QTY } from "./model";

const CART = "cz-cart";
const LAST = "cz-last-order";

function read<T>(store: Storage, key: string): T | null {
  try {
    return JSON.parse(store.getItem(key) ?? "null") as T | null;
  } catch {
    return null;
  }
}
function write(store: Storage, key: string, value: unknown) {
  try {
    if (value === null) store.removeItem(key);
    else store.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode or storage full: the cart still works for this page view.
  }
}

export function useCart(tag: string) {
  const [lines, setLines] = useState<Line[]>(() => {
    const saved = read<{ tag: string; lines: Line[] }>(sessionStorage, CART);
    return saved?.tag === tag ? saved.lines : [];
  });
  useEffect(() => write(sessionStorage, CART, lines.length ? { tag, lines } : null), [tag, lines]);

  const add = useCallback((id: string, options: string[], qty = 1) => {
    const key = lineKey(id, options);
    setLines((prev) => {
      const found = prev.find((l) => l.key === key);
      if (found) return prev.map((l) => (l.key === key ? { ...l, qty: Math.min(MAX_QTY, l.qty + qty) } : l));
      return [...prev, { key, id, options: [...options].sort(), qty: Math.min(MAX_QTY, qty) }];
    });
  }, []);
  const change = useCallback((key: string, delta: number) => {
    setLines((prev) =>
      prev.flatMap((l) => {
        if (l.key !== key) return [l];
        const qty = Math.min(MAX_QTY, l.qty + delta);
        return qty > 0 ? [{ ...l, qty }] : [];
      }),
    );
  }, []);
  const remove = useCallback((key: string) => setLines((prev) => prev.filter((l) => l.key !== key)), []);
  // Cleared straight away in storage too: the menu unmounts right after an order is placed,
  // before the effect above would run.
  const clear = useCallback(() => {
    write(sessionStorage, CART, null);
    setLines([]);
  }, []);
  return { lines, add, change, remove, clear };
}

export type LastOrder = { theatre: string; lines: Line[] };
export const lastOrder = () => read<LastOrder>(localStorage, LAST);
export const rememberOrder = (order: LastOrder) => write(localStorage, LAST, order);

/** The cart this browser is tracking, so the menu can link back to it. */
const TRACK = "cz-basket";
export const trackedBasketId = () => read<string>(localStorage, TRACK);
export const trackBasket = (id: string | null) => write(localStorage, TRACK, id);
