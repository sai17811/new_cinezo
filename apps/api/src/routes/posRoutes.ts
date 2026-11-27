/** Counter point of sale. Store managers, kitchen staff and the theatre admin can sell; runners can't. */
import type { Request, Router } from "express";
import { z } from "zod";
import {
  cancelSale, closeShift, openShift, pollSale, posQuote, posSale, recentSales, simulateQrPayment, storeShifts,
} from "../../../../packages/core/src/pos";

type Member = (req: Request, roles: string[]) => Promise<{ user: string; role: string; store: string }>;
const sellers = ["owner", "kitchen"];
const lines = z.array(z.object({ id: z.uuid(), qty: z.int().min(1).max(20), options: z.array(z.uuid()).max(10).optional() })).min(1).max(40);
const rupees = z.int().min(0).max(10_000_000); // paise

export function registerPosRoutes(api: Router, member: Member): void {
  api.get("/stores/:store/pos/shift", async (req, res) => {
    const { store } = await member(req, sellers);
    res.json(await storeShifts(store));
  });

  api.post("/stores/:store/pos/shift", async (req, res) => {
    const { store, user } = await member(req, sellers);
    const b = z.object({ opening_float: rupees }).parse(req.body);
    await openShift(store, user, b.opening_float);
    res.status(201).json(await storeShifts(store));
  });

  api.post("/stores/:store/pos/shift/close", async (req, res) => {
    const { store, user } = await member(req, sellers);
    const b = z.object({ counted_cash: rupees, note: z.string().trim().max(200).optional() }).parse(req.body);
    res.json(await closeShift(store, user, b.counted_cash, b.note));
  });

  api.post("/stores/:store/pos/quote", async (req, res) => {
    const { store } = await member(req, sellers);
    const b = z.object({ items: lines, promoCode: z.string().trim().max(20).optional() }).parse(req.body);
    res.json(await posQuote(store, b.items, b.promoCode));
  });

  api.get("/stores/:store/pos/sales", async (req, res) => {
    const { store } = await member(req, sellers);
    res.json(await recentSales(store));
  });

  api.post("/stores/:store/pos/sales", async (req, res) => {
    const { store, user } = await member(req, sellers);
    const b = z
      .object({
        items: lines,
        promoCode: z.string().trim().max(20).optional(),
        payment: z.enum(["upi", "cash"]),
        kitchen: z.boolean().default(false),
        cashGiven: rupees.optional(),
      })
      .parse(req.body);
    res.status(201).json(await posSale(store, user, b, req.get("idempotency-key") ?? ""));
  });

  api.get("/stores/:store/pos/sales/:id", async (req, res) => {
    const { store } = await member(req, sellers);
    res.json(await pollSale(store, z.uuid().parse(req.params.id)));
  });

  api.post("/stores/:store/pos/sales/:id/cancel", async (req, res) => {
    const { store } = await member(req, sellers);
    const id = z.uuid().parse(req.params.id);
    await cancelSale(store, id);
    res.json({ ok: true });
  });

  // Local preview only (404 elsewhere): stands in for the customer paying the UPI QR.
  api.post("/stores/:store/pos/sales/:id/test-payment", async (req, res) => {
    const { store } = await member(req, sellers);
    res.json(await simulateQrPayment(store, z.uuid().parse(req.params.id)));
  });
}
