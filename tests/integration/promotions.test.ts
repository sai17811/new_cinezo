/** Offer arithmetic: discount amounts, caps, minimums and how a discount is split across lines. */
import test from "node:test";
import assert from "node:assert/strict";
import { allocate, describeOffer, discountFor, normaliseCode } from "../../packages/core/src/promotions";

const percent = (value: number, max_discount: number | null = null, min_order = 0) =>
  ({ kind: "percent" as const, value, max_discount, min_order });
const flat = (value: number, min_order = 0) => ({ kind: "flat" as const, value, max_discount: null, min_order });

test("percentage offers round down and respect their cap", () => {
  assert.equal(discountFor(percent(10), 35_050), 3_505);
  assert.equal(discountFor(percent(15), 33_333), 4_999);
  assert.equal(discountFor(percent(50, 10_000), 60_000), 10_000);
});

test("minimum order is enforced and the customer always pays at least ₹1", () => {
  assert.equal(discountFor(percent(10, null, 30_000), 29_999), 0);
  assert.equal(discountFor(percent(10, null, 30_000), 30_000), 3_000);
  assert.equal(discountFor(flat(5_000), 4_000), 3_900);
  assert.equal(discountFor(flat(5_000), 100), 0);
});

test("a discount is split across lines in proportion and sums exactly", () => {
  const shares = allocate([20_000, 9_000, 4_000], 3_301);
  assert.equal(shares.reduce((a, b) => a + b, 0), 3_301);
  assert.deepEqual(shares.slice(0, 2), [2_000, 900]);
  assert.deepEqual(allocate([12_345], 999), [999]);
  assert.deepEqual(allocate([10_000, 10_000], 0), [0, 0]);
});

test("codes are normalised and offers are described in plain words", () => {
  assert.equal(normaliseCode("  welcome 30 "), "WELCOME30");
  assert.equal(normaliseCode(undefined), "");
  assert.equal(describeOffer(percent(10, 10_000, 30_000)), "10% off (up to ₹100) on orders over ₹300");
  assert.equal(describeOffer(flat(3_000)), "₹30 off");
});

test("cart discounts leave every line something to pay and sum exactly", async () => {
  const { allocateFair } = await import("../../packages/core/src/promotions");
  const lines = [100000, 150, 9000, 120];
  const shares = allocateFair(lines, 109170 - 100);
  assert.equal(shares.reduce((a, b) => a + b, 0), 109070);
  assert.ok(shares.every((s, i) => s < lines[i]));
  assert.throws(() => allocateFair([100], 100));
});
