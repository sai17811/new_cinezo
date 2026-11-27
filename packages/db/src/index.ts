import pg from "pg";
import { readFile } from "node:fs/promises";
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 12,
  statement_timeout: 10000,
});
pool.on("error", () =>
  console.error("Idle database connection closed; pool will reconnect"),
);
export async function transaction<T>(
  work: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const value = await work(client);
    await client.query("commit");
    return value;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}
export async function migrate() {
  const files = [
    "001_pilot.sql",
    "002_refunds.sql",
    "003_gateway.sql",
    "004_operations.sql",
    "005_staff.sql",
    "006_flow.sql",
    "007_pricing.sql",
    "008_reconcile.sql",
    "009_access.sql",
    "010_legacy_tags.sql",
    "011_catalog.sql",
    "012_menu_details.sql",
    "013_performance_indexes.sql",
    "014_theatre_subscriptions.sql",
    "015_promotions.sql",
    "016_theatre_payments.sql",
    "017_pos.sql",
    "018_inventory.sql",
    "019_staff_invites.sql",
    "020_baskets_interval_options.sql",
  ];
  await transaction(async (c) => {
    await c.query("select pg_advisory_xact_lock(724001)");
    await c.query(
      "create table if not exists schema_versions(version integer primary key)",
    );
    for (const [index, file] of files.entries()) {
      if (
        (
          await c.query(
            "select version from schema_versions where version=$1",
            [index + 1],
          )
        ).rowCount
      )
        continue;
      await c.query(
        await readFile(
          new URL("../migrations/" + file, import.meta.url),
          "utf8",
        ),
      );
      await c.query("insert into schema_versions values($1)", [index + 1]);
    }
  });
}
