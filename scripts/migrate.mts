/** Run as an explicit, serialized release step before starting API/worker. */
import { validateReleaseConfiguration } from "./release-preflight.mjs";
import { migrate, pool } from "../packages/db/src/index";
async function main() {
  const issues = validateReleaseConfiguration();
  if (issues.length) throw Error(issues.join("; "));
  if (!process.env.DATABASE_URL) throw Error("DATABASE_URL must be set for migrations");
  try { await migrate(); console.log("Database migrations completed"); }
  finally { await pool.end(); }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
