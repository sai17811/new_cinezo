/**
 * Sizes and add-ons for menu items. An item with sizes always gets exactly one size
 * (the first, usually "Regular", when none is chosen, so older clients and the POS
 * keep working). Add-ons are optional. Each option changes the item's base price.
 */
import type { PoolClient } from "pg";
import { Problem } from "./commerce";

type Query = Pick<PoolClient, "query">;
export type ChosenOption = { id: string; kind: "size" | "addon"; name: string; price_delta: number };
export type LineInput = { id: string; qty: number; options?: string[] };

/** Identity of a cart line: the same item with different options is a different line. */
export const lineKey = (l: LineInput) => `${l.id}:${[...(l.options ?? [])].sort().join(",")}`;

export function assertDistinctLines(lines: LineInput[]) {
  if (new Set(lines.map(lineKey)).size !== lines.length) throw new Problem(400, "Duplicate item");
}

/** The options a line will be charged for, validated against the item's current options. */
export async function resolveOptions(q: Query, itemId: string, chosen: string[] = []): Promise<ChosenOption[]> {
  const rows = (
    await q.query("select id,kind,name,price_delta,available from item_options where item_id=$1 order by kind desc, position, name", [itemId])
  ).rows as (ChosenOption & { available: boolean })[];
  const picked = new Set(chosen);
  if (picked.size !== chosen.length) throw new Problem(400, "Each option can be picked once");
  for (const id of picked) {
    const row = rows.find((r) => r.id === id);
    if (!row?.available) throw new Problem(409, "An option you picked is no longer available");
  }
  const sizes = rows.filter((r) => r.kind === "size" && r.available);
  const chosenSizes = sizes.filter((r) => picked.has(r.id));
  if (chosenSizes.length > 1) throw new Problem(400, "Pick one size");
  const size = chosenSizes[0] ?? sizes[0];
  const addons = rows.filter((r) => r.kind === "addon" && picked.has(r.id));
  return [...(size ? [size] : []), ...addons].map(({ id, kind, name, price_delta }) => ({ id, kind, name, price_delta }));
}

export const optionsPrice = (options: ChosenOption[]) => options.reduce((n, o) => n + o.price_delta, 0);
