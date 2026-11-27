import { migrate, pool } from "../packages/db/src/index";
import { seedFixture } from "../packages/db/src/fixture";
async function main() {
  await migrate();
  const f = await seedFixture();
  console.log("Local seat URL: http://127.0.0.1:3100/?tag=" + f.tag);
  console.log("Staff URL: http://127.0.0.1:3100/staff");
  console.table(f.members.map(({ email, role }) => ({ email, role })));
  console.log("Disposable local password:", f.pass);
}
main().finally(() => pool.end());
