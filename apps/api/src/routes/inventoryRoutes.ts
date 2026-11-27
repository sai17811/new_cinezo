/**
 * Store inventory. Managers and kitchen staff record deliveries, wastage and stock counts;
 * only managers (and the theatre admin) see costs, stock value and margin, and set reorder levels.
 */
import type { Request, Router } from "express";
import { z } from "zod";
import {
  inventoryOverview, receiveDelivery, recentDeliveries, recordCount, recordWastage, setReorderLevel, stockHistory, wasteReasons,
  type WasteReason,
} from "../../../../packages/core/src/inventory";

type Member = (req: Request, roles: string[]) => Promise<{ user: string; role: string; store: string }>;
const staff = ["owner", "kitchen"];
const qty = z.int().min(1).max(100000);
const paise = z.int().min(0).max(10_000_000);

export function registerInventoryRoutes(api: Router, member: Member): void {
  api.get("/stores/:store/inventory", async (req, res) => {
    const { store, role } = await member(req, staff);
    res.json(await inventoryOverview(store, role === "owner"));
  });

  api.get("/stores/:store/inventory/history", async (req, res) => {
    const { store, role } = await member(req, staff);
    const item = req.query.item ? z.uuid().parse(req.query.item) : null;
    res.json(await stockHistory(store, item, role === "owner"));
  });

  api.get("/stores/:store/inventory/deliveries", async (req, res) => {
    const { store, role } = await member(req, staff);
    res.json(await recentDeliveries(store, role === "owner"));
  });

  api.post("/stores/:store/inventory/deliveries", async (req, res) => {
    const { store, user, role } = await member(req, staff);
    const b = z
      .object({
        supplier: z.string().trim().min(1).max(100),
        invoice: z.string().trim().max(60).optional(),
        note: z.string().trim().max(200).optional(),
        lines: z.array(z.object({ item: z.uuid(), qty, unit_cost: paise.optional() })).min(1).max(100),
      })
      .parse(req.body);
    res.status(201).json(
      await receiveDelivery(store, user, {
        supplier: b.supplier,
        invoice: b.invoice,
        note: b.note,
        // Costs are a manager's call; kitchen staff record quantities only.
        lines: b.lines.map((l) => ({ item: l.item, qty: l.qty, unitCost: role === "owner" ? l.unit_cost : undefined })),
      }),
    );
  });

  api.post("/stores/:store/inventory/wastage", async (req, res) => {
    const { store, user } = await member(req, staff);
    const reasons = Object.keys(wasteReasons) as [WasteReason, ...WasteReason[]];
    const b = z
      .object({ lines: z.array(z.object({ item: z.uuid(), qty, reason: z.enum(reasons), note: z.string().trim().max(120).optional() })).min(1).max(100) })
      .parse(req.body);
    res.status(201).json(await recordWastage(store, user, b.lines));
  });

  api.post("/stores/:store/inventory/counts", async (req, res) => {
    const { store, user, role } = await member(req, staff);
    const b = z
      .object({ note: z.string().trim().max(200).optional(), lines: z.array(z.object({ item: z.uuid(), counted: z.int().min(0).max(100000) })).min(1).max(300) })
      .parse(req.body);
    const result = await recordCount(store, user, b.lines, b.note);
    res.status(201).json(role === "owner" ? result : { ...result, variance_value: undefined });
  });

  api.patch("/stores/:store/inventory/items/:id", async (req, res) => {
    const { store } = await member(req, ["owner"]);
    const b = z.object({ low_stock: z.int().min(0).max(100000) }).parse(req.body);
    await setReorderLevel(store, z.uuid().parse(req.params.id), b.low_stock);
    res.json({ ok: true });
  });
}
