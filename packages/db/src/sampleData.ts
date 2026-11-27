/**
 * Local preview only: turns the disposable fixture database into five theatres
 * on Cinezo subscriptions. Each theatre has one admin, five counters of about ten
 * items each (sizes, add-ons), five theatre-wide runners, 11 seats, 30 orders and
 * three carts that span counters.
 * Orders run through the real checkout, capture and order-change functions so
 * ledgers, statements and events stay consistent. Registers short sign-in codes.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { pool, transaction } from "./index";
import { captureBasket, checkoutBasket } from "../../core/src/basket";
import { capture, changeOrder, checkout, hash } from "../../core/src/commerce";
import { passwordHash } from "../../core/src/auth";
import { fixtureMode } from "../../core/src/gateway";
import { registerDevCode } from "../../core/src/devCodes";
import { seal } from "../../core/src/secrets";
import { closeShift, openShift, posSale, shiftSummary, simulateQrPayment } from "../../core/src/pos";
import { receiveDelivery, recordCount, recordWastage } from "../../core/src/inventory";
import type { seedFixture } from "./fixture";

type Fixture = Awaited<ReturnType<typeof seedFixture>>;
type Target = "RECEIVED" | "PREPARING" | "READY" | "OUT_FOR_DELIVERY" | "DELIVERED" | "COLLECTED" | "CANCELLED";
type Delivery = "staff" | "claim" | "assigned";
/** A sample menu item. Prices in rupees; sizes and add-ons as [name, price change in rupees]. No image: its photo in images/menu. */
type MenuItem = {
  name: string; price: number; category: string; image?: string | null; description: string;
  popular?: boolean; veg?: boolean; sizes?: [string, number][]; addons?: [string, number][];
};

const theatres = [
  { name: "Aurora Cineplex", city: "Indiranagar, Bengaluru", plan: "growth", status: "active" },
  { name: "Lakeshore Screens", city: "Powai, Mumbai", plan: "enterprise", status: "active" },
  { name: "Meridian Talkies", city: "Banjara Hills, Hyderabad", plan: "growth", status: "trial" },
  { name: "Saffron Cinemas", city: "Anna Nagar, Chennai", plan: "growth", status: "past_due" },
  { name: "Monsoon Multiplex", city: "Koregaon Park, Pune", plan: "enterprise", status: "active" },
] as const;

const tub: [string, number][] = [["Regular", 0], ["Large", 90]];
const glass: [string, number][] = [["300 ml", 0], ["500 ml", 40]];
// Every theatre runs the same five counters; delivery modes differ so each flow has data.
const storeTypes: { name: string; delivery: Delivery; menu: MenuItem[] }[] = [
  { name: "Popcorn Counter", delivery: "staff", menu: [
    { name: "Salted popcorn", price: 200, category: "Popcorn", image: "salted-popcorn.webp", description: "Freshly popped, butter and salt", popular: true, sizes: [["Regular", 0], ["Large", 80], ["Jumbo tub", 150]], addons: [["Extra butter", 30], ["Peri-peri seasoning", 20]] },
    { name: "Caramel popcorn", price: 240, category: "Popcorn", image: "caramel-popcorn.webp", description: "Crackly caramel glaze", popular: true, sizes: tub, addons: [["Extra caramel drizzle", 30]] },
    { name: "Cheese popcorn", price: 260, category: "Popcorn", image: "cheese-popcorn.webp", description: "Cheddar dust on hot popcorn", sizes: tub, addons: [["Cheese dip", 40]] },
    { name: "Half and half popcorn", price: 250, category: "Popcorn", description: "Salted and caramel in one tub", sizes: tub },
    { name: "Peri-peri popcorn", price: 230, category: "Popcorn", description: "Smoky chilli seasoning", sizes: tub },
    { name: "Tomato chilli popcorn", price: 230, category: "Popcorn", description: "Tangy tomato, a little heat", sizes: tub },
    { name: "Kettle corn", price: 240, category: "Popcorn", description: "Sweet and salty, popped in the kettle", sizes: tub },
    { name: "Popcorn and cola combo", price: 350, category: "Combos", image: "popcorn-cola-combo.webp", description: "Regular salted popcorn and a 300 ml cola", popular: true, addons: [["Make the popcorn large", 80], ["Make the cola 500 ml", 40]] },
    { name: "Couple combo", price: 650, category: "Combos", description: "Two large popcorns and two 500 ml colas" },
    { name: "Family combo", price: 950, category: "Combos", description: "Jumbo tub, two regular tubs and four colas" },
  ] },
  { name: "Snack Bar", delivery: "claim", menu: [
    { name: "Cheese nachos", price: 220, category: "Snacks", image: "cheese-nachos.webp", description: "Corn chips with hot cheese sauce", popular: true, addons: [["Jalapeños", 30], ["Extra cheese sauce", 40], ["Salsa", 20]] },
    { name: "Fries", price: 180, category: "Snacks", image: "fries.webp", description: "Golden and salted, with ketchup", sizes: [["Regular", 0], ["Large", 60]], addons: [["Peri-peri", 20], ["Cheese dip", 40]] },
    { name: "Loaded fries", price: 260, category: "Snacks", description: "Fries, cheese sauce, jalapeños and onions" },
    { name: "Samosas", price: 120, category: "Snacks", image: "samosas.webp", description: "Spiced potato, two pieces, with chutney" },
    { name: "Masala corn cup", price: 140, category: "Snacks", description: "Buttered sweet corn, chaat masala, lime" },
    { name: "Garlic bread", price: 160, category: "Snacks", description: "Four pieces", addons: [["Add cheese", 40]] },
    { name: "Chicken nuggets", price: 240, category: "Snacks", veg: false, description: "Crisp nuggets with a dip", sizes: [["6 pieces", 0], ["9 pieces", 100]], addons: [["Barbecue dip", 20]] },
    { name: "Veg burger", price: 200, category: "Meals", image: "veg-burger.webp", description: "Crispy patty, lettuce, house sauce", addons: [["Cheese slice", 30]] },
    { name: "Chicken burger", price: 260, category: "Meals", veg: false, description: "Grilled chicken, lettuce, mayo", addons: [["Cheese slice", 30]] },
    { name: "Paneer tikka wrap", price: 240, category: "Meals", description: "Tandoori paneer, onions, mint chutney" },
  ] },
  { name: "Beverage Bar", delivery: "assigned", menu: [
    { name: "Coke", price: 90, category: "Beverages", image: "coke.webp", description: "Chilled", popular: true, sizes: glass, addons: [["No ice", 0]] },
    { name: "Pepsi", price: 90, category: "Beverages", image: "pepsi.webp", description: "Chilled", sizes: glass, addons: [["No ice", 0]] },
    { name: "Sprite", price: 90, category: "Beverages", description: "Lemon-lime, chilled", sizes: glass, addons: [["No ice", 0]] },
    { name: "Water bottle", price: 40, category: "Beverages", image: "water-bottle.webp", description: "Packaged drinking water, 500 ml" },
    { name: "Fresh lime soda", price: 120, category: "Beverages", description: "Made to order, sweet or salted on request" },
    { name: "Lemon iced tea", price: 140, category: "Beverages", description: "Brewed and chilled", sizes: [["Regular", 0], ["Large", 40]] },
    { name: "Mango shake", price: 160, category: "Beverages", description: "Alphonso pulp and milk", addons: [["Ice cream scoop", 50]] },
    { name: "Orange juice", price: 130, category: "Beverages", description: "Chilled, no added sugar" },
    { name: "Sparkling water", price: 100, category: "Beverages", description: "330 ml" },
    { name: "Red Bull", price: 180, category: "Beverages", description: "250 ml can" },
  ] },
  { name: "Coffee & Desserts", delivery: "staff", menu: [
    { name: "Cold coffee", price: 200, category: "Coffee", image: "cold-coffee.webp", description: "Thick and frothy", popular: true, sizes: [["Regular", 0], ["Large", 60]], addons: [["Ice cream scoop", 50], ["Extra shot", 40]] },
    { name: "Cappuccino", price: 160, category: "Coffee", description: "Double shot, steamed milk", sizes: [["Regular", 0], ["Large", 40]], addons: [["Extra shot", 40], ["Oat milk", 40]] },
    { name: "Masala chai", price: 80, category: "Coffee", description: "Ginger and cardamom" },
    { name: "Hot chocolate", price: 180, category: "Coffee", description: "Dark cocoa, steamed milk", addons: [["Marshmallows", 30]] },
    { name: "Ice cream", price: 150, category: "Dessert", image: "ice-cream.webp", description: "Vanilla and strawberry", sizes: [["Single scoop", 0], ["Double scoop", 70]], addons: [["Chocolate sauce", 20]] },
    { name: "Chocolate brownie", price: 160, category: "Dessert", description: "Warm, fudgy centre", addons: [["Ice cream scoop", 50]] },
    { name: "Choco lava cake", price: 180, category: "Dessert", description: "Molten chocolate centre" },
    { name: "Gulab jamun", price: 120, category: "Dessert", description: "Two pieces, warm" },
    { name: "Cookies", price: 100, category: "Dessert", description: "Two chocolate chip cookies" },
    { name: "Kulfi stick", price: 90, category: "Dessert", description: "Malai pista" },
  ] },
  { name: "Express Kiosk", delivery: "claim", menu: [
    { name: "Grab-and-go combo", price: 330, category: "Combos", image: "popcorn-cola-combo.webp", description: "Regular salted popcorn and a 300 ml cola, packed to carry" },
    { name: "Potato chips", price: 50, category: "Snacks", description: "Classic salted, 52 g" },
    { name: "Nachos packet", price: 80, category: "Snacks", description: "Cheese flavour, 60 g" },
    { name: "Trail mix", price: 120, category: "Snacks", description: "Nuts, seeds and raisins" },
    { name: "Peanut chikki", price: 40, category: "Snacks", description: "Jaggery and peanuts" },
    { name: "Energy bar", price: 80, category: "Snacks", description: "Oats and dates" },
    { name: "Chocolate bar", price: 60, category: "Dessert", description: "Milk chocolate, 40 g" },
    { name: "Candy pack", price: 70, category: "Dessert", description: "Fruit gums" },
    { name: "Iced tea can", price: 110, category: "Beverages", description: "Peach, 300 ml" },
    { name: "Coconut water", price: 90, category: "Beverages", description: "Tender coconut, 200 ml" },
    // A ₹10 order for checking Razorpay test checkout end to end (no photo: it shows a drawn tile).
    { name: "Payment test item", price: 10, category: "Snacks", image: null, description: "₹10 item for testing Razorpay checkout. Remove before going live." },
  ] },
];
// The fixture's two stores become theatre 1's Popcorn Counter and Coffee & Desserts.
const fixtureStoreType = [0, 3];

// 30 orders per theatre: 11 open now, 19 finished across the last 13 days.
const plan: [Target, number][] = [
  ["RECEIVED", 3], ["PREPARING", 3], ["READY", 3], ["OUT_FOR_DELIVERY", 2],
  ["DELIVERED", 12], ["COLLECTED", 4], ["CANCELLED", 3],
];

export type SampleCode = { code: string; role: string; store: string };
export type SampleTheatre = { theatre: string; city: string; plan: string; status: string; admin: string; seatTag: string };
type SeedStore = { id: string; owner: string; delivery: Delivery; items: string[] };

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export async function seedSampleData(data: Fixture) {
  if (!fixtureMode()) throw Error("Local fixture database required");
  // Every seeded account shares the fixture's disposable password (printed by `npm run dev`).
  const password = await passwordHash(data.pass);
  const fixtureTheatre = (
    await pool.query("select theatre_id from stores where id=$1", [data.stores[0].store])
  ).rows[0].theatre_id as string;
  const fixtureRunners = data.members.filter((m) => m.role === "runner").map((m) => m.user);

  const admin = await staff(pool, "admin@cinezo.invalid", password);
  await pool.query("insert into platform_roles values($1,'admin'),($1,'finance')", [admin]);
  // The fixture made a store owner a platform admin for tests; previews keep roles separate.
  await pool.query("delete from platform_roles where staff_id=$1", [data.members[0].user]);
  registerDevCode("ADMIN-1000", admin);
  const codes: SampleCode[] = [{ code: "ADMIN-1000", role: "Cinezo admin + finance", store: "All theatres" }];
  const summary: SampleTheatre[] = [];
  let orders = 0;

  for (const [t, spec] of theatres.entries()) {
    const n = t + 1;
    const domain = `${slug(spec.name)}.invalid`;
    const built = await transaction(async (c) => {
      const theatre = t === 0
        ? fixtureTheatre
        : ((await c.query("insert into theatres(name) values($1) returning id", [spec.name])).rows[0].id as string);
      await c.query("update theatres set name=$2, city=$3, created=now()-make_interval(days=>$4::int) where id=$1",
        [theatre, spec.name, spec.city, spec.status === "trial" ? 9 : 120 - t * 15]);
      await subscribe(c, theatre, spec.plan, spec.status);
      // Each theatre's own (fixture) Razorpay test account. Theatre 1 has the fixture's already.
      if (t > 0)
        await c.query(
          "insert into theatre_gateways(theatre_id,key_id,key_secret,webhook_secret,mode) values($1,$2,$3,$4,'test')",
          [theatre, `rzp_test_${slug(spec.name).replace(/-/g, "").slice(0, 12)}`, seal(randomBytes(12).toString("hex")), seal(randomBytes(12).toString("hex"))],
        );

      // Seats: theatre 1 keeps the fixture's seat (its tag is printed), each gets 11.
      const seatTags = t === 0 ? [data.tag] : [];
      while (seatTags.length < 11) {
        const i = seatTags.length, tag = randomBytes(20).toString("hex");
        await c.query("insert into seats(theatre_id,label,tag_hash,closes) values($1,$2,$3,now()+interval '8 hours')",
          [theatre, `Screen ${1 + (i % 3)} · ${"ABCDEFGH"[i % 8]}${4 + i}`, hash(tag)]);
        seatTags.push(tag);
      }

      const theatreAdmin = await staff(c, `admin@${domain}`, password);
      await c.query("insert into theatre_members(staff_id,theatre_id,role) values($1,$2,'admin')", [theatreAdmin, theatre]);
      registerDevCode(`THEATRE-${n}`, theatreAdmin);
      codes.push({ code: `THEATRE-${n}`, role: "Theatre admin", store: spec.name });

      const stores: SeedStore[] = [];
      for (const [k, type] of storeTypes.entries()) {
        const fixtureIndex = t === 0 ? fixtureStoreType.indexOf(k) : -1;
        const fixture = fixtureIndex >= 0 ? data.stores[fixtureIndex] : undefined;
        const id = fixture?.store
          ?? ((await c.query("insert into stores(theatre_id,name) values($1,$2) returning id",
            [theatre, type.name])).rows[0].id as string);
        // Subscription model: no commission, no payee review, live immediately.
        await c.query(
          `update stores set name=$2,
             accepting=true, pickup=true, seat_delivery=true, delivery=$3, max_open=25000 where id=$1`,
          [id, type.name, type.delivery]);
        const items: string[] = [];
        for (const [i, item] of type.menu.entries()) {
          // Items without a cut-out use a photo from images/menu (see its CREDITS.md).
          const image = item.image === undefined ? `menu/${slug(item.name)}.webp` : item.image;
          const values = [item.name, item.price * 100, item.category, image, item.description, item.popular ?? false, item.veg ?? true];
          let itemId: string;
          if (fixture && i === 0) {
            await c.query("update items set name=$2, price=$3, stock=500, category=$4, image_key=$5, description=$6, popular=$7, veg=$8 where id=$1",
              [fixture.item, ...values]);
            itemId = fixture.item;
          } else
            itemId = (await c.query(
              "insert into items(store_id,name,price,stock,category,image_key,description,popular,veg) values($1,$2,$3,500,$4,$5,$6,$7,$8) returning id",
              [id, ...values])).rows[0].id;
          const options = [...(item.sizes ?? []).map((o) => ["size", ...o] as const), ...(item.addons ?? []).map((o) => ["addon", ...o] as const)];
          for (const [position, [kind, name, delta]] of options.entries())
            await c.query("insert into item_options(item_id,kind,name,price_delta,position) values($1,$2,$3,$4,$5)",
              [itemId, kind, name, delta * 100, position]);
          items.push(itemId);
        }
        // Fixture stores already have a manager and kitchen; their store runners become theatre runners below.
        let owner: string, kitchen: string;
        if (fixture) {
          owner = data.members.find((m) => m.store === id && m.role === "owner")!.user;
          kitchen = data.members.find((m) => m.store === id && m.role === "kitchen")!.user;
          await c.query("delete from memberships where store_id=$1 and role='runner'", [id]);
          // Same readable emails as the other theatres' staff.
          await c.query("update staff set email=$2 where id=$1", [owner, `${slug(type.name)}.manager@${domain}`]);
          await c.query("update staff set email=$2 where id=$1", [kitchen, `${slug(type.name)}.kitchen@${domain}`]);
        } else {
          owner = await staff(c, `${slug(type.name)}.manager@${domain}`, password);
          kitchen = await staff(c, `${slug(type.name)}.kitchen@${domain}`, password);
          await c.query("insert into memberships values($1,$3,'owner'),($2,$3,'kitchen')", [owner, kitchen, id]);
        }
        registerDevCode(`MANAGER-${n}${k + 1}`, owner);
        registerDevCode(`KITCHEN-${n}${k + 1}`, kitchen);
        stores.push({ id, owner, delivery: type.delivery, items });
      }

      // Offers the theatre runs itself: automatic, code for every store, code for one store, and one that has ended.
      const popcorn = stores[0].id;
      await c.query(
        `insert into promotions(theatre_id,store_id,name,code,kind,value,max_discount,min_order,starts,ends,usage_limit,active,created_by) values
          ($1,null,'Interval saver',null,'percent',10,10000,30000,now()-interval '14 days',null,null,true,$3),
          ($1,null,'Welcome offer','WELCOME30','flat',3000,null,0,now()-interval '14 days',null,500,true,$3),
          ($1,$2,'Big tub deal','POPCORN15','percent',15,15000,40000,now()-interval '7 days',now()+interval '21 days',200,true,$3),
          ($1,null,'Festival weekend','FESTIVE20','percent',20,20000,0,now()-interval '30 days',now()-interval '20 days',null,false,$3)`,
        [theatre, popcorn, theatreAdmin]);

      const runners: string[] = [];
      for (let r = 0; r < 5; r++) {
        let runner: string;
        if (t === 0 && fixtureRunners[r]) {
          runner = fixtureRunners[r];
          await c.query("update staff set email=$2 where id=$1", [runner, `runner${r + 1}@${domain}`]);
        } else runner = await staff(c, `runner${r + 1}@${domain}`, password);
        await c.query("insert into theatre_members(staff_id,theatre_id,role) values($1,$2,'runner')", [runner, theatre]);
        registerDevCode(`RUNNER-${n}${r + 1}`, runner);
        runners.push(runner);
      }
      return { seatTags, stores, runners };
    });

    await seedStockStart(built.stores);
    orders += await placeOrders(built.stores, built.runners, built.seatTags, t);
    orders += await seedBaskets(built.stores, built.seatTags, t);
    orders += await seedCounter(built.stores, t);
    await seedStockAfter(built.stores, t);
    summary.push({ theatre: spec.name, city: spec.city, plan: spec.plan, status: spec.status, admin: `THEATRE-${n}`, seatTag: built.seatTags[0] });
  }
  codes.push(
    { code: "MANAGER-11 … 55", role: "Store manager", store: "MANAGER-<theatre><store>" },
    { code: "KITCHEN-11 … 55", role: "Kitchen", store: "KITCHEN-<theatre><store>" },
    { code: "RUNNER-11 … 55", role: "Runner (whole theatre)", store: "RUNNER-<theatre><runner>" },
  );
  return { codes, theatres: summary, orders, stores: storeTypes.map((s) => s.name) };
}

async function staff(c: PoolClient | typeof pool, email: string, password: string) {
  return (await c.query("insert into staff(email,password_hash) values($1,$2) returning id", [email, password])).rows[0].id as string;
}

/** Subscription plus monthly invoices: paid history, and an overdue bill for the past-due theatre. */
async function subscribe(c: PoolClient, theatre: string, planId: string, status: string) {
  const { monthly_paise } = (await c.query("select monthly_paise from plans where id=$1", [planId])).rows[0];
  if (status === "trial") {
    await c.query(
      "insert into subscriptions(theatre_id,plan_id,status,period_start,period_end) values($1,$2,'trial',current_date-9,current_date+5)",
      [theatre, planId]);
    return;
  }
  const month = "date_trunc('month', current_date)::date";
  await c.query(
    `insert into subscriptions(theatre_id,plan_id,status,period_start,period_end)
     values($1,$2,$3,${month},(${month} + interval '1 month')::date)`,
    [theatre, planId, status]);
  for (let back = 3; back >= 0; back--) {
    const state = status === "past_due" && back === 1 ? "overdue" : status === "past_due" && back === 0 ? "due" : "paid";
    await c.query(
      `insert into subscription_invoices(theatre_id,plan_id,amount,period_start,period_end,due,status,paid_at)
       select $1,$2,$3,s,(s + interval '1 month')::date,s+7,$4::text,
         case when $4::text='paid' then (s+3)::timestamptz end
       from (select (${month} - make_interval(months=>$5::int))::date as s) p`,
      [theatre, planId, monthly_paise, state, back]);
  }
}

/** Steps to reach a stage. `runner` steps are done by a theatre runner, the rest by the store manager. */
function steps(target: Target, delivery: Delivery, pickup: boolean): [string, "owner" | "runner"][] {
  const prep: [string, "owner"][] = [["accept", "owner"], ["ready", "owner"]];
  const handover: [string, "owner" | "runner"][] =
    delivery === "staff" ? [["dispatch", "owner"]]
    : delivery === "claim" ? [["claim", "runner"], ["dispatch", "runner"]]
    : [["assign", "owner"], ["dispatch", "runner"]];
  const deliverer = delivery === "staff" ? "owner" : "runner";
  switch (target) {
    case "RECEIVED": return [];
    case "PREPARING": return [["accept", "owner"]];
    case "READY": return prep;
    case "OUT_FOR_DELIVERY": return pickup ? prep : [...prep, ...handover];
    case "DELIVERED": return pickup ? prep : [...prep, ...handover, ["deliver", deliverer]];
    case "COLLECTED": return [...prep, ["collect", "owner"]];
    case "CANCELLED": return [["reject", "owner"]];
  }
}

async function placeOrders(stores: SeedStore[], runners: string[], seatTags: string[], theatreIndex: number) {
  const placed: { id: string; target: Target }[] = [];
  let n = 0;
  for (const [target, count] of plan)
    for (let i = 0; i < count; i++, n++) {
      const store = stores[(n + theatreIndex) % stores.length];
      const runner = runners[n % runners.length];
      const pickup = target === "COLLECTED" || (["RECEIVED", "PREPARING", "READY", "CANCELLED"].includes(target) && n % 4 === 3);
      const lines = new Map<string, number>();
      for (let k = 0; k <= n % 3; k++)
        lines.set(store.items[(n * 3 + k * 5) % store.items.length], 1 + ((n + k) % 3));
      const order = await checkout(
        {
          store: store.id,
          seatTag: seatTags[n % seatTags.length],
          method: pickup ? "pickup" : "seat",
          items: [...lines].map(([id, qty]) => ({ id, qty })),
          // Every fourth customer types the welcome code; others get any automatic offer they qualify for.
          promoCode: n % 4 === 1 ? "WELCOME30" : undefined,
        },
        randomUUID(),
      );
      const { total } = (await pool.query("select total from orders where id=$1", [order.id])).rows[0];
      await capture(order.id, `fixture_pay_${order.id}`, total, "INR");
      for (const [action, by] of steps(target, store.delivery, pickup)) {
        const { version } = (await pool.query("select version from orders where id=$1", [order.id])).rows[0];
        await changeOrder(order.id, store.id, by === "runner" ? runner : store.owner, {
          action: action as "accept",
          version,
          runner: action === "assign" ? runner : undefined,
          code: action === "collect" ? order.collection : undefined,
        });
      }
      placed.push({ id: order.id, target });
    }

  // Spread history so dashboards have a trend: finished orders over the last 13 days
  // at show times (12:00–23:00), open orders within the last ~2 hours.
  await transaction(async (c) => {
    let past = 0;
    for (const [i, { id, target }] of placed.entries()) {
      const open = !["DELIVERED", "COLLECTED", "CANCELLED"].includes(target);
      const minutesAgo = open ? 3 + ((i * 7) % 110) : (1 + (past++ % 13)) * 1440 - 60 * (((i * 3) % 11) - 4);
      // Sample "new" orders keep their acceptance window for the whole preview session.
      await c.query(
        "update orders set created=now()-make_interval(mins=>$2::int), accepted_deadline=case when state='RECEIVED' then now()+interval '8 hours' else accepted_deadline end where id=$1",
        [id, minutesAgo]);
      // Realistic timings, so "ready in about N min" on the menu comes from real history:
      // paid 30 s after ordering, accepted in 2–4 min, ready 6–12 min after payment, then delivery.
      const accept = 120 + ((i * 37) % 120), ready = 360 + ((i * 53) % 360), out = ready + 60 + ((i * 29) % 60);
      await c.query(
        `update events e set created=least(now(), o.created + make_interval(secs => 30 + case e.action
           when 'accept' then $2::int when 'reject' then $2::int when 'ready' then $3::int
           when 'claim' then $3::int + 20 when 'assign' then $3::int + 20 when 'dispatch' then $4::int
           when 'deliver' then $4::int + 180 + ($5::int % 120) when 'collect' then $3::int + 120 + ($5::int % 120)
           else 0 end))
         from orders o where o.id=e.order_id and o.id=$1`,
        [id, accept, ready, out, i * 41]);
    }
  });
  return placed.length;
}

/**
 * Carts that span counters, paid once: one going to the kitchen now, one held for the
 * interval and one pickup for the interval, so the kitchen's interval lane has orders.
 */
async function seedBaskets(stores: SeedStore[], seatTags: string[], theatreIndex: number) {
  const carts: { stores: number[]; method: "seat" | "pickup"; deliverAt: "now" | "interval" }[] = [
    { stores: [0, 2], method: "seat", deliverAt: "now" },
    { stores: [1, 2, 3], method: "seat", deliverAt: "interval" },
    { stores: [0, 3], method: "pickup", deliverAt: "interval" },
  ];
  for (const [n, cart] of carts.entries()) {
    const items = cart.stores.map((k, j) => ({ id: stores[k].items[(n + j + theatreIndex) % stores[k].items.length], qty: 1 + (j % 2) }));
    const placed = await checkoutBasket(
      { seatTag: seatTags[(n + 3) % seatTags.length], method: cart.method, deliverAt: cart.deliverAt, items },
      randomUUID(),
    );
    const { total } = (await pool.query("select total from baskets where id=$1", [placed.id])).rows[0];
    await captureBasket(placed.id, `fixture_pay_${placed.id}`, total, "INR");
  }
  return carts.length;
}

/**
 * Counter (POS) history for every store: yesterday's closed shift and today's open one,
 * rung up through the real POS functions. One theatre's drawers come up ₹20 short.
 */
async function seedCounter(stores: SeedStore[], theatreIndex: number) {
  let sales = 0;
  const sell = async (store: SeedStore, n: number, payment: "cash" | "upi", kitchen = false) => {
    const items = [{ id: store.items[n % store.items.length], qty: 1 + (n % 2) }];
    const sale = await posSale(store.id, store.owner, { items, payment, kitchen }, randomUUID());
    if (payment === "upi") await simulateQrPayment(store.id, sale.id);
    sales++;
    return sale.id as string;
  };
  for (const store of stores) {
    // Yesterday: float ₹2,000, a few cash and UPI sales, counted at close.
    const past = await openShift(store.id, store.owner, 200000);
    const pastSales = [await sell(store, 0, "cash"), await sell(store, 1, "upi"), await sell(store, 2, "cash")];
    const expected = (await shiftSummary(past)).expected_cash;
    await closeShift(store.id, store.owner, theatreIndex === 3 ? expected - 2000 : expected, theatreIndex === 3 ? "Drawer short, checking with staff" : undefined);
    await pool.query("update pos_shifts set opened_at=now()-interval '27 hours', closed_at=now()-interval '19 hours' where id=$1", [past]);
    await pool.query("update orders set created=now()-interval '24 hours'+make_interval(mins=>array_position($1::uuid[],id)*25) where id=any($1::uuid[])", [pastSales]);
    // Today: an open shift with a cash sale and a UPI sale sent to the kitchen.
    const today = await openShift(store.id, store.owner, 200000);
    await pool.query("update pos_shifts set opened_at=now()-interval '2 hours' where id=$1", [today]);
    await sell(store, 3, "cash");
    await sell(store, 4, "upi", true);
  }
  return sales;
}

/**
 * Inventory history, in ledger order: opening stock two weeks ago at a realistic cost
 * (34–43% of the selling price), then the sales (seeded above), then today's delivery,
 * wastage and weekly count. A few items start thin so they end up low on stock.
 */
async function seedStockStart(stores: SeedStore[]) {
  for (const [k, store] of stores.entries())
    for (const [i, item] of store.items.entries()) {
      const thin = (i + k) % 4 === 3;
      await pool.query(
        "update items set stock=$2, unit_cost=round(price*$3::numeric)::int, low_stock=case when category='Combos' then 15 else 25 end where id=$1",
        [item, thin ? 24 : 400, 0.34 + ((i * 7 + k) % 10) / 100],
      );
      await pool.query(
        "insert into stock_movements(item_id,store_id,kind,change,balance,unit_cost,reason,actor,created) select id,store_id,'opening',stock,stock,unit_cost,'Opening stock',$2,now()-interval '14 days' from items where id=$1",
        [item, store.owner],
      );
    }
}

const suppliers = ["Metro Cash & Carry", "Sri Balaji Distributors", "FreshPop Foods"];
async function seedStockAfter(stores: SeedStore[], theatreIndex: number) {
  // Sales were back-dated with their orders; give their stock entries the same times.
  await pool.query(
    "update stock_movements m set created=o.created from orders o where o.id=m.order_id and m.store_id=any($1::uuid[])",
    [stores.map((s) => s.id)],
  );
  for (const [k, store] of stores.entries()) {
    const stock = async () => new Map<string, { stock: number; unit_cost: number | null }>(
      (await pool.query("select id,stock,unit_cost from items where store_id=$1", [store.id])).rows.map((r) => [r.id, r]),
    );
    let now = await stock();
    await receiveDelivery(store.id, store.owner, {
      supplier: suppliers[(theatreIndex + k) % suppliers.length],
      invoice: `INV-${2611 + theatreIndex * 10 + k}`,
      lines: store.items.slice(0, 2).map((item) => ({ item, qty: 120, unitCost: Math.round((now.get(item)?.unit_cost ?? 5000) * 1.05) })),
    });
    const last = store.items[store.items.length - 1];
    if ((now.get(last)?.stock ?? 0) >= 3) await recordWastage(store.id, store.owner, [{ item: last, qty: 3, reason: "expired" }]);
    now = await stock();
    // Weekly count: everything matches except two units of the second item.
    await recordCount(
      store.id,
      store.owner,
      // …and, so the menu shows both states, one dessert counted as gone and one drink nearly gone.
      store.items.map((item, i) => ({
        item,
        counted: k === 3 && i === 6 ? 0 : k === 2 && i === 6 ? 3 : Math.max(0, (now.get(item)?.stock ?? 0) - (i === 1 ? 2 : 0)),
      })),
      "Weekly count",
    );
  }
}
