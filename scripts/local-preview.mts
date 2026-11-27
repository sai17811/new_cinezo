import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
const splitDev = process.argv.includes("--dev");
if (splitDev) process.env.CINEZO_DEV_VITE = "1";
const pass = randomBytes(24).toString("hex");

// A port held by another preview (or anything else) is skipped: try the next one up,
// so 3100 busy -> 3101. Without this, embedded-postgres rejects with `undefined`.
const PORT_ATTEMPTS = 20;
function portFree(port: number) {
  return new Promise<boolean>((resolve) => {
    const probe = createServer()
      .once("error", () => resolve(false))
      .once("listening", () => probe.close(() => resolve(true)));
    probe.listen(port, "127.0.0.1");
  });
}
async function freePort(preferred: number, use: string) {
  for (let port = preferred; port < preferred + PORT_ATTEMPTS; port++) {
    if (await portFree(port)) {
      if (port !== preferred) console.log(`${use}: port ${preferred} is busy, using ${port}`);
      return port;
    }
  }
  console.error(
    `\nCannot start Cinezo preview: ${use} ports ${preferred}-${preferred + PORT_ATTEMPTS - 1} are all in use.` +
      `\nTo see what holds them on Windows:  netstat -ano | findstr :${preferred}\n`,
  );
  process.exit(1);
}
const pgPort = await freePort(Number(process.env.TEST_PG_PORT ?? 54840), "Postgres"),
  apiPort = await freePort(Number(process.env.PORT ?? 3100), "API"),
  webPort = splitDev ? await freePort(5173, "Frontend") : null,
  webUrl = `http://127.0.0.1:${webPort}`;
// Vite reads these to proxy to this API; the API reads CINEZO_WEB_PORT to accept this Vite origin.
process.env.CINEZO_API_PORT = String(apiPort);
if (webPort) process.env.CINEZO_WEB_PORT = String(webPort);

// Loaded only after the port check: importing it registers exit hooks that print a notice on early exit.
const { default: EmbeddedPostgres } = await import("embedded-postgres");
const dir = await mkdtemp(join(tmpdir(), "cinezo-preview-"));
Object.assign(process.env, {
  APP_ENV: "local",
  PAYMENTS_MODE: "fixture",
  PILOT_SECRET: randomBytes(32).toString("hex"),
  DATABASE_URL:
    "postgres://pilot:" + pass + "@127.0.0.1:" + pgPort + "/postgres",
});
const pgLog: string[] = [];
const cluster = new EmbeddedPostgres({
  databaseDir: dir,
  port: pgPort,
  user: "pilot",
  password: pass,
  persistent: false,
  autoRehydrateSymlinks: true,
  // UTF-8 whatever the Windows code page, so ₹ and Indian-language item names store correctly.
  initdbFlags: ["--encoding=UTF8", "--locale=C"],
  postgresFlags: ["-c", "unix_socket_directories=", "-c", "io_method=sync"],
  // Keep the tail of Postgres output so a failed start can say why.
  onLog: (message: string) => {
    pgLog.push(message);
    if (pgLog.length > 20) pgLog.shift();
  },
});
try {
  await cluster.initialise();
  await cluster.start();
} catch (error) {
  console.error("\nEmbedded Postgres failed to start. Last Postgres output:\n");
  console.error(pgLog.join("").trim() || "(none)");
  if (error) console.error("\n", error);
  process.exit(1);
}
const { migrate, pool } = await import("../packages/db/src/index");
await migrate();
const data = await (await import("../packages/db/src/fixture")).seedFixture();
// Browser tests (FIXTURE_FILE) keep the minimal fixture; manual previews get sample data.
const sample = process.env.FIXTURE_FILE
  ? null
  : await (await import("../packages/db/src/sampleData")).seedSampleData(data);
const app = (await import("../apps/api/src/app")).createApp();
const server = app.listen(
  apiPort,
  "127.0.0.1",
  async () => {
    const url =
      "http://127.0.0.1:" + (server.address() as { port: number }).port;
    if (process.env.FIXTURE_FILE)
      await writeFile(
        process.env.FIXTURE_FILE,
        JSON.stringify({ url, ...data }),
        { mode: 0o600 },
      );
    else {
      const site = splitDev ? webUrl : url;
      console.log(`Staff sign-in: ${site}/staff    Cinezo admin: ${site}/admin`);
      if (!sample) {
        console.log("Seat menu:", `${site}/?tag=${data.tag}`);
        console.table(data.members.map(({ email, role }) => ({ email, role })));
      } else {
        console.log(`\nSample data: ${sample.theatres.length} theatres × ${sample.stores.length} stores × 5 runners, ${sample.orders} orders.`);
        console.table(sample.theatres.map(({ theatre, city, plan, status, admin }) => ({ theatre, city, plan, status, "admin code": admin })));
        console.log("Customer seat menus (one per theatre):");
        for (const [i, t] of sample.theatres.entries()) console.log(`  ${i + 1}. ${t.theatre.padEnd(18)} ${site}/?tag=${t.seatTag}`);
        console.log("\nQuick sign-in codes (local preview only) - enter on /staff:");
        console.table(sample.codes);
        console.log(`Stores: ${sample.stores.map((s, i) => `${i + 1} ${s}`).join(" · ")}`);
        console.log("Example: MANAGER-12 = theatre 1, Snack Bar.  RUNNER-34 = theatre 3, runner 4.");
      }
      console.log("Password for every seeded email (local only):", data.pass);
    }
  },
);
const vite = splitDev
  ? spawn(process.execPath, ["node_modules/vite/bin/vite.js", "--config", "apps/web/vite.config.ts"], {
      stdio: "inherit",
      env: process.env,
    })
  : null;
if (splitDev) {
  console.log(`\nCinezo frontend: ${webUrl}`);
  console.log(`Cinezo backend:  http://127.0.0.1:${apiPort}`);
  console.log(`API status:      http://127.0.0.1:${apiPort}/health/ready\n`);
}
const worker = spawn(
  process.execPath,
  ["--import", "tsx", "apps/worker/src/main.ts"],
  { stdio: "inherit" },
);
async function stop() {
  const exited = once(worker, "exit");
  worker.kill();
  vite?.kill();
  server.closeAllConnections();
  server.close();
  await exited;
  await pool.end();
  await cluster.stop();
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
