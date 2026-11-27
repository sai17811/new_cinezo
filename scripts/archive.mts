import { readFile, writeFile } from "node:fs/promises";
import { pool, migrate } from "../packages/db/src/index";
import { snapshot, restore } from "../packages/db/src/archive";
const [mode, path] = process.argv.slice(2),
  key = Buffer.from(process.env.BACKUP_ENCRYPTION_KEY ?? "", "hex");
if (!path || !process.env.DATABASE_URL || key.length !== 32)
  throw Error(
    "Supply backup|restore, filename, DATABASE_URL and a 64-hex-character BACKUP_ENCRYPTION_KEY",
  );
try {
  if (mode === "backup")
    await writeFile(path, await snapshot(pool, key), {
      mode: 0o600,
      flag: "wx",
    });
  else if (mode === "restore") {
    await migrate();
    await restore(pool, key, await readFile(path));
  } else throw Error("Choose backup or restore");
} finally {
  await pool.end();
}
