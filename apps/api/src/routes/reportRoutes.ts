/** Store-scoped financial and operational reports.
 * This router deliberately requires owner authorization on every endpoint.
 */
import type { Router, Request } from "express";
import { getPlatformOverview, getStoreReport } from "../storeReports";

type Platform = (req: Request, roles: string[]) => Promise<unknown>;
/** Cross-store overview for the admin dashboard. Read-only; platform roles only. */
export function registerPlatformReportRoutes(api: Router, platform: Platform): void {
  api.get("/platform/overview", async (req, res) => {
    await platform(req, ["admin", "finance", "support"]);
    res.json(await getPlatformOverview());
  });
}

type Member = (req: Request, roles: string[]) => Promise<{ user: string; role: string; store: string }>;
export function registerReportRoutes(api: Router, member: Member): void {
  api.get("/stores/:store/reports", async (req, res) => {
    const { store } = await member(req, ["owner"]);
    res.json(await getStoreReport(store, req.query));
  });
  api.get("/stores/:store/reports.csv", async (req, res) => {
    const { store } = await member(req, ["owner"]);
    const report = await getStoreReport(store, req.query);
    const columns = ["day", "paid_orders", "gross_paise", "discount_paise", "seat_orders", "pickup_orders", "counter_orders", "completed_orders", "cancelled_paid_orders"] as const;
    const csvCell = (value: unknown) => '"' + String(value ?? "").replace(/^[=+@-]/, "'$&").replaceAll('"', '""') + '"';
    res.type("text/csv").attachment(`cinezo-report-${report.from}-${report.to}.csv`).send([
      columns.join(","),
      ...report.daily.map(row => columns.map(column => csvCell((row as Record<string, unknown>)[column])).join(",")),
    ].join("\r\n"));
  });
}
