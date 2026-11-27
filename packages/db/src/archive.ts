import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { gzipSync, gunzipSync } from "node:zlib";
type Table = { name: string; rows: Record<string, unknown>[] };
type Snapshot = { version: number; tables: Table[] };
const tables =
  "theatres stores seats items staff memberships sessions promotions pos_shifts baskets orders pos_payments basket_gateway_orders stock_deliveries stock_counts stock_movements staff_invites item_options order_lines payments journal movements events refund_requests delivery_issues gateway_orders webhook_inbox platform_roles audit_log settlement_matches invites auth_attempts show_rules provider_disputes data_requests menu_price_history agreements service_flags event_outbox legacy_import reset_tokens privacy_actions menu_versions legacy_tags order_credits support_actions plans subscriptions subscription_invoices theatre_members theatre_gateways".split(
    " ",
  );
function identifier(s: string) {
  if (!/^[a-z_]+$/.test(s)) throw Error("Invalid identifier");
  return '"' + s + '"';
}
export async function snapshot(pool: Pool, key: Buffer) {
  const c = await pool.connect();
  try {
    await c.query("begin isolation level repeatable read read only");
    const actual = (
      await c.query(
        "select tablename from pg_tables where schemaname='public' and tablename<>'schema_versions'",
      )
    ).rows;
    if (
      actual.length !== tables.length ||
      actual.some((r) => !tables.includes(r.tablename))
    )
      throw Error("Update archive schema before backup");
    const snap: Snapshot = {
      version: (await c.query("select max(version) v from schema_versions"))
        .rows[0].v,
      tables: [],
    };
    for (const name of tables)
      snap.tables.push({
        name,
        rows: (await c.query("select * from " + identifier(name))).rows,
      });
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", key, iv),
      data = Buffer.concat([
        cipher.update(gzipSync(JSON.stringify(snap))),
        cipher.final(),
      ]);
    await c.query("commit");
    return Buffer.concat([Buffer.from("CZB1"), iv, cipher.getAuthTag(), data]);
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}
export async function restore(pool: Pool, key: Buffer, blob: Buffer) {
  if (blob.subarray(0, 4).toString() !== "CZB1")
    throw Error("Invalid backup header");
  const dec = createDecipheriv("aes-256-gcm", key, blob.subarray(4, 16));
  dec.setAuthTag(blob.subarray(16, 32));
  const snap: Snapshot = JSON.parse(
    gunzipSync(
      Buffer.concat([dec.update(blob.subarray(32)), dec.final()]),
    ).toString(),
  );
  if (snap.tables.map((t) => t.name).join() !== tables.join())
    throw Error("Schema mismatch");
  const c = await pool.connect();
  try {
    await c.query("begin");
    await c.query(
      "lock table " +
        tables.map(identifier).join(",") +
        " in access exclusive mode",
    );
    if (
      (await c.query("select max(version) v from schema_versions")).rows[0]
        .v !== snap.version
    )
      throw Error("Version mismatch");
    // Tables that migrations pre-fill; the backup's rows replace them.
    const seeded = ["service_flags", "plans"];
    for (const name of tables)
      if (
        !seeded.includes(name) &&
        (await c.query("select 1 from " + identifier(name) + " limit 1"))
          .rowCount
      )
        throw Error("Restore requires an empty migrated target");
    for (const name of seeded) await c.query("delete from " + identifier(name));
    await c.query("alter table events disable trigger queue_order_event");
    for (const { name, rows } of snap.tables) {
      for (const row of rows) {
        const cols = Object.keys(row);
        await c.query(
          "insert into " +
            identifier(name) +
            "(" +
            cols.map(identifier).join(",") +
            ") overriding system value values(" +
            cols.map((_, i) => "$" + (i + 1)).join(",") +
            ")",
          Object.values(row),
        );
      }
      const seq = (
        await c.query(
          "select pg_get_serial_sequence($1,'id') seq from information_schema.columns where table_schema='public' and table_name=$1 and column_name='id' and is_identity='YES'",
          [name],
        )
      ).rows[0]?.seq;
      if (seq && rows.length)
        await c.query(
          "select setval($1,(select max(id) from " +
            identifier(name) +
            "),true)",
          [seq],
        );
    }
    await c.query("alter table events enable trigger queue_order_event");
    await c.query("commit");
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
}
