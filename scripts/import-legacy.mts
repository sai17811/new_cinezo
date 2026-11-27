import { DatabaseSync } from "node:sqlite";
import { pool, transaction, migrate } from "../packages/db/src/index";
const file = process.argv[2];
if (!file)
  throw Error("Supply a read-only legacy SQLite copy. Default is dry-run.");
const apply = process.argv.includes("--stage");
const sqlite = new DatabaseSync(file, { readOnly: true });
try {
  const rows = sqlite.prepare("select id,json from orders order by t").all();
  const report = { rows: rows.length, paidPaise: 0, quarantined: 0 };
  if (apply) await migrate();
  const staging: unknown[][] = [];
  for (const row of rows) {
    let total: number | null = null,
      state = "unknown",
      reason = "Seller and payment reference require verification";
    try {
      const order = JSON.parse(String(row.json));
      total = Math.round(Number(order.total) * 100);
      if (!Number.isSafeInteger(total) || total < 0) throw Error();
      state = String(order.status);
      if (
        order.paid === "Razorpay" &&
        order.razorpayOrderId &&
        [
          "RECEIVED",
          "PREPARING",
          "READY",
          "OUT_FOR_DELIVERY",
          "DELIVERED",
        ].includes(state)
      )
        report.paidPaise += total;
    } catch {
      total = null;
      reason = "Invalid or incomplete legacy payload";
    }
    staging.push([row.id, total, state, reason]);
    report.quarantined++;
  }
  if (apply)
    await transaction(async (c) => {
      for (const data of staging)
        await c.query(
          "insert into legacy_import(source_id,total_paise,status,reason) values($1,$2,$3,$4) on conflict(source_id) do nothing",
          data,
        );
    });
  console.log(
    JSON.stringify(
      { mode: apply ? "quarantine staging" : "dry run", ...report },
      null,
      2,
    ),
  );
} finally {
  sqlite.close();
  await pool.end();
}
