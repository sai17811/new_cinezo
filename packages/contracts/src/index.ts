import { z } from "zod";
export const checkoutSchema = z.object({
  store: z.uuid(),
  seatTag: z.string().min(16).max(200),
  method: z.enum(["seat", "pickup"]),
  expectedTotal: z.int().positive().optional(),
  promoCode: z.string().trim().max(20).optional(),
  items: z
    .array(z.object({ id: z.uuid(), qty: z.int().min(1).max(10), options: z.array(z.uuid()).max(10).optional() }))
    .min(1)
    .max(20),
});
export type Checkout = z.infer<typeof checkoutSchema>;
/** One cart for the whole theatre: items from any counter, paid once. */
export const basketSchema = z.object({
  seatTag: z.string().min(16).max(200),
  method: z.enum(["seat", "pickup"]),
  deliverAt: z.enum(["now", "interval"]).default("now"),
  expectedTotal: z.int().positive().optional(),
  promoCode: z.string().trim().max(20).optional(),
  items: z
    .array(z.object({ id: z.uuid(), qty: z.int().min(1).max(10), options: z.array(z.uuid()).max(10).optional() }))
    .min(1)
    .max(30),
});
export type BasketInput = z.infer<typeof basketSchema>;
export const actionSchema = z.object({
  action: z.enum([
    "accept",
    "ready",
    "claim",
    "assign",
    "dispatch",
    "deliver",
    "collect",
    "reject",
    "release",
  ]),
  version: z.int().nonnegative(),
  runner: z.uuid().optional(),
  code: z.string().max(32).optional(),
});
export type Action = z.infer<typeof actionSchema>;
