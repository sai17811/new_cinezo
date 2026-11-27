import { randomBytes } from "node:crypto";
import { transaction } from "./index";
import { hash } from "../../core/src/commerce";
import { passwordHash } from "../../core/src/auth";
import { seal } from "../../core/src/secrets";
export async function seedFixture() {
  if (
    process.env.APP_ENV !== "local" ||
    process.env.PAYMENTS_MODE !== "fixture"
  )
    throw Error("Local fixture database required");
  const tag = randomBytes(20).toString("hex"),
    pass = randomBytes(16).toString("hex");
  const encoded = await passwordHash(pass);
  return transaction(async (c) => {
    const theatre = (
      await c.query(
        "insert into theatres(name) values('Cinezo preview') returning id",
      )
    ).rows[0].id;
    // The theatre's own (fixture) Razorpay account: customers pay the theatre directly.
    await c.query(
      "insert into theatre_gateways(theatre_id,key_id,key_secret,webhook_secret,mode) values($1,'rzp_test_fixture1',$2,$3,'test')",
      [theatre, seal("fixture-key-secret"), seal("fixture-webhook-secret")],
    );
    await c.query(
      "insert into seats(theatre_id,label,tag_hash,closes) values($1,'Screen 1 · F12',$2,now()+interval '8 hours')",
      [theatre, hash(tag)],
    );
    const stores = [],
      members = [];
    for (const name of ["Cinema counter", "Coffee counter"]) {
      const store = (
        await c.query(
          "insert into stores(theatre_id,name,accepting,pickup) values($1,$2,true,true) returning id",
          [theatre, name],
        )
      ).rows[0].id;
      await c.query("update stores set max_open=25000 where id=$1", [store]);
      const item = (
        await c.query(
          "insert into items(store_id,name,price,stock) values($1,$2,20000,100) returning id",
          [store, name === "Cinema counter" ? "Salted popcorn" : "Cold coffee"],
        )
      ).rows[0].id;
      await c.query("update items set category=$2,image_key=$3 where id=$1", [
        item,
        name === "Cinema counter" ? "Popcorn" : "Beverages",
        name === "Cinema counter" ? "salted-popcorn.webp" : "cold-coffee.webp",
      ]);
      stores.push({ store, item });
      for (const role of ["owner", "runner", "runner", "kitchen"]) {
        const email =
          role + "-" + randomBytes(4).toString("hex") + "@fixture.invalid";
        const user = (
          await c.query(
            "insert into staff(email,password_hash) values($1,$2) returning id",
            [email, encoded],
          )
        ).rows[0].id;
        await c.query("insert into memberships values($1,$2,$3)", [
          user,
          store,
          role,
        ]);
        members.push({ email, user, role, store });
      }
    }
    await c.query(
      "insert into platform_roles values($1,'finance'),($1,'admin')",
      [members[0].user],
    );
    return { tag, pass, stores, members };
  });
}
