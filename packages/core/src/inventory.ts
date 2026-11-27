/**
 * Store inventory for menu items. Every stock change is a row in stock_movements with
 * a reason and the balance after it: sales and returns (written by checkout and the POS),
 * deliveries, wastage, stock counts and opening stock. Deliveries keep a weighted-average
 * unit cost, which gives stock value, wastage cost and margin.
 */
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { pool, transaction } from "../../db/src/index";
import { Problem } from "./commerce";

export const wasteReasons = { expired: "Expired", damaged: "Damaged", spilled: "Spilled or dropped", quality: "Quality issue", staff: "Staff meal", other: "Other" } as const;
export type WasteReason = keyof typeof wasteReasons;

type Locked = { id: string; name: string; stock: number; unit_cost: number | null };

/** Lock this store's items for the lines, in a stable order, and refuse duplicates or foreign items. */
async function lockItems(c: PoolClient, store: string, ids: string[]) {
  if (new Set(ids).size !== ids.length) throw new Problem(400, "Each item can appear only once");
  const rows = (
    await c.query("select id,name,stock,unit_cost from items where store_id=$1 and id=any($2::uuid[]) order by id for update", [store, ids])
  ).rows as Locked[];
  if (rows.length !== ids.length) throw new Problem(404, "Item unavailable");
  return new Map(rows.map((r) => [r.id, r]));
}

async function move(
  c: PoolClient,
  row: Locked,
  store: string,
  change: number,
  m: { kind: "delivery" | "wastage" | "count" | "adjustment"; actor: string; reason?: string; unitCost?: number | null; deliveryId?: string; countId?: string },
) {
  const balance = row.stock + change;
  if (balance < 0) throw new Problem(409, `Only ${row.stock} ${row.name} in stock`);
  await c.query("update items set stock=$2 where id=$1", [row.id, balance]);
  await c.query(
    `insert into stock_movements(item_id,store_id,kind,change,balance,unit_cost,delivery_id,count_id,reason,actor)
     values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [row.id, store, m.kind, change, balance, m.unitCost ?? row.unit_cost, m.deliveryId ?? null, m.countId ?? null, m.reason ?? null, m.actor],
  );
  row.stock = balance;
}

/** Stock arriving from a supplier. A unit cost updates the item's weighted-average cost. */
export async function receiveDelivery(
  store: string,
  actor: string,
  input: { supplier: string; invoice?: string; note?: string; lines: { item: string; qty: number; unitCost?: number }[] },
) {
  return transaction(async (c) => {
    const items = await lockItems(c, store, input.lines.map((l) => l.item));
    const costed = input.lines.filter((l) => l.unitCost !== undefined);
    const delivery = (
      await c.query(
        "insert into stock_deliveries(store_id,supplier,invoice,note,total_cost,received_by) values($1,$2,$3,$4,$5,$6) returning id",
        [store, input.supplier, input.invoice || null, input.note || null,
          costed.length ? costed.reduce((n, l) => n + l.qty * (l.unitCost ?? 0), 0) : null, actor],
      )
    ).rows[0].id as string;
    for (const line of input.lines) {
      const row = items.get(line.item)!;
      if (line.unitCost !== undefined) {
        // Weighted average: what's already on the shelf at its cost, plus this delivery at its cost.
        const average = row.unit_cost === null || row.stock <= 0
          ? line.unitCost
          : Math.round((row.stock * row.unit_cost + line.qty * line.unitCost) / (row.stock + line.qty));
        await c.query("update items set unit_cost=$2 where id=$1", [row.id, average]);
        row.unit_cost = average;
      }
      await move(c, row, store, line.qty, { kind: "delivery", actor, deliveryId: delivery, unitCost: line.unitCost ?? row.unit_cost, reason: input.supplier });
    }
    return { id: delivery, items: input.lines.length };
  });
}

/** Stock thrown away or used up without a sale. */
export async function recordWastage(store: string, actor: string, lines: { item: string; qty: number; reason: WasteReason; note?: string }[]) {
  return transaction(async (c) => {
    const items = await lockItems(c, store, lines.map((l) => l.item));
    let value = 0;
    for (const line of lines) {
      const row = items.get(line.item)!;
      value += line.qty * (row.unit_cost ?? 0);
      await move(c, row, store, -line.qty, { kind: "wastage", actor, reason: wasteReasons[line.reason] + (line.note ? ` · ${line.note}` : "") });
    }
    return { items: lines.length, value };
  });
}

/** A physical count. Stock is set to what's on the shelf; the difference is recorded as variance. */
export async function recordCount(store: string, actor: string, lines: { item: string; counted: number }[], note?: string) {
  return transaction(async (c) => {
    const items = await lockItems(c, store, lines.map((l) => l.item));
    const result = lines.map((l) => {
      const row = items.get(l.item)!;
      return { item: row.id, name: row.name, expected: row.stock, counted: l.counted, difference: l.counted - row.stock, unit_cost: row.unit_cost };
    });
    const units = result.reduce((n, r) => n + r.difference, 0);
    const value = result.reduce((n, r) => n + r.difference * (r.unit_cost ?? 0), 0);
    const id = randomUUID();
    await c.query(
      "insert into stock_counts(id,store_id,counted_by,items_counted,variance_units,variance_value,note) values($1,$2,$3,$4,$5,$6,$7)",
      [id, store, actor, lines.length, units, value, note || null],
    );
    for (const r of result)
      if (r.difference !== 0)
        await move(c, items.get(r.item)!, store, r.difference, { kind: "count", actor, countId: id, reason: `Counted ${r.counted}, expected ${r.expected}` });
    return { id, lines: result.map(({ unit_cost: _, ...r }) => r), variance_units: units, variance_value: value };
  });
}

export async function setReorderLevel(store: string, item: string, level: number) {
  const r = await pool.query("update items set low_stock=$3 where id=$1 and store_id=$2 returning id", [item, store, level]);
  if (!r.rowCount) throw new Problem(404, "Item unavailable");
}

/** Stock levels with days of cover from the last 7 days' sales. Costs only when `withCosts`. */
export async function inventoryOverview(store: string, withCosts: boolean) {
  const rows = (
    await pool.query(
      `select i.id,i.name,i.category,i.stock,i.low_stock,i.unit_cost,i.price,i.tax_bps,i.available,
         coalesce(sum(-m.change) filter (where m.kind='sale' and m.created>now()-interval '7 days'),0)
           - coalesce(sum(m.change) filter (where m.kind='cancel' and m.created>now()-interval '7 days'),0) as sold_7d,
         coalesce(sum(-m.change) filter (where m.kind='wastage' and m.created>now()-interval '30 days'),0) as wasted_30d,
         coalesce(sum(-m.change*coalesce(m.unit_cost,0)) filter (where m.kind='wastage' and m.created>now()-interval '30 days'),0) as wasted_value_30d
       from items i left join stock_movements m on m.item_id=i.id and m.created>now()-interval '30 days'
       where i.store_id=$1 group by i.id order by i.name`,
      [store],
    )
  ).rows;
  const items = rows.map((r) => {
    const sold = Math.max(0, Number(r.sold_7d)), perDay = sold / 7;
    const net = (r.price * 10000) / (10000 + r.tax_bps); // price before GST
    const status = r.stock === 0 ? "out" : r.stock <= r.low_stock ? "low" : "ok";
    const base = {
      id: r.id as string, name: r.name as string, category: r.category as string, available: r.available as boolean,
      stock: r.stock as number, low_stock: r.low_stock as number, status, sold_7d: sold,
      days_left: perDay > 0 ? Math.floor(r.stock / perDay) : null, wasted_30d: Number(r.wasted_30d),
    };
    if (!withCosts) return base;
    return {
      ...base,
      unit_cost: r.unit_cost as number | null,
      value: r.unit_cost === null ? null : r.stock * r.unit_cost,
      margin: r.unit_cost === null || net <= 0 ? null : Math.round(((net - r.unit_cost) / net) * 100),
      wasted_value_30d: Number(r.wasted_value_30d),
    };
  });
  const lastCount = (
    await pool.query(
      "select sc.counted_at,sc.items_counted,sc.variance_units,sc.variance_value,s.email as counted_by from stock_counts sc left join staff s on s.id=sc.counted_by where sc.store_id=$1 order by sc.counted_at desc limit 1",
      [store],
    )
  ).rows[0] ?? null;
  const summary = {
    items: items.length,
    low: items.filter((i) => i.status === "low").length,
    out: items.filter((i) => i.status === "out").length,
    wasted_units_30d: items.reduce((n, i) => n + i.wasted_30d, 0),
    ...(withCosts && {
      stock_value: items.reduce((n, i) => n + ("value" in i && i.value ? i.value : 0), 0),
      wasted_value_30d: items.reduce((n, i) => n + ("wasted_value_30d" in i ? i.wasted_value_30d : 0), 0),
      uncosted: items.filter((i) => "unit_cost" in i && i.unit_cost === null).length,
    }),
    last_count: lastCount && (withCosts ? lastCount : { ...lastCount, variance_value: undefined }),
  };
  return { items, summary, costs: withCosts };
}

/** Recent stock changes, newest first, optionally for one item. */
export async function stockHistory(store: string, item: string | null, withCosts: boolean) {
  const rows = (
    await pool.query(
      `select m.id,m.kind,m.change,m.balance,m.unit_cost,m.reason,m.created,i.name as item,s.email as actor,o.code as order_code,d.invoice
       from stock_movements m join items i on i.id=m.item_id left join staff s on s.id=m.actor
       left join orders o on o.id=m.order_id left join stock_deliveries d on d.id=m.delivery_id
       where m.store_id=$1 and ($2::uuid is null or m.item_id=$2) order by m.id desc limit 150`,
      [store, item],
    )
  ).rows;
  return withCosts ? rows : rows.map(({ unit_cost: _, ...r }) => r);
}

export async function recentDeliveries(store: string, withCosts: boolean) {
  const rows = (
    await pool.query(
      `select d.id,d.supplier,d.invoice,d.note,d.total_cost,d.received_at,s.email as received_by,
         (select json_agg(json_build_object('item',i.name,'qty',m.change,'unit_cost',m.unit_cost) order by i.name)
            from stock_movements m join items i on i.id=m.item_id where m.delivery_id=d.id) as lines
       from stock_deliveries d left join staff s on s.id=d.received_by where d.store_id=$1 order by d.received_at desc limit 15`,
      [store],
    )
  ).rows;
  if (withCosts) return rows;
  return rows.map(({ total_cost: _, lines, ...r }) => ({
    ...r,
    lines: (lines as { item: string; qty: number }[] | null)?.map(({ item, qty }) => ({ item, qty })) ?? [],
  }));
}
