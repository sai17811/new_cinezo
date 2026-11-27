import EmbeddedPostgres from "embedded-postgres";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
const seconds = Number(process.env.LOAD_SECONDS ?? 600),
  viewers = Number(process.env.LOAD_VIEWERS ?? 1000),
  rate = 20;
const port = Number(process.env.TEST_PG_PORT ?? 54853),
  pass = randomBytes(24).toString("hex");
const dir = await mkdtemp(join(tmpdir(), "cinezo-load-"));
const pg = new EmbeddedPostgres({
  databaseDir: dir,
  port,
  user: "pilot",
  password: pass,
  persistent: false,
  autoRehydrateSymlinks: true,
  // UTF-8 whatever the Windows code page, so ₹ and Indian-language item names store correctly.
  initdbFlags: ["--encoding=UTF8", "--locale=C"],
  postgresFlags: ["-c", "unix_socket_directories=", "-c", "io_method=sync"],
  onLog: () => {},
});
Object.assign(process.env, {
  DATABASE_URL: "postgres://pilot:" + pass + "@127.0.0.1:" + port + "/postgres",
  APP_ENV: "local",
  PAYMENTS_MODE: "fixture",
  PILOT_SECRET: randomBytes(32).toString("hex"),
});
await pg.initialise();
await pg.start();
const { pool, migrate } = await import("../../packages/db/src/index");
await migrate();
const f = await (await import("../../packages/db/src/fixture")).seedFixture(),
  { store, item } = f.stores[0];
await pool.query("update items set stock=$1 where id=$2", [
  seconds * rate + 10,
  item,
]);
const app = (await import("../../apps/api/src/app")).createApp();
const server = app.listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const origin =
    "http://127.0.0.1:" +
    (server.address() as { port: number }).port +
    "/api/v1",
  cancel = new AbortController();
const body = JSON.stringify({
  store,
  seatTag: f.tag,
  method: "seat",
  items: [{ id: item, qty: 1 }],
});
const start = () =>
  fetch(origin + "/orders", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "idempotency-key": randomUUID(),
    },
    body,
  });
let failures = 0;
const latencies: number[] = [],
  jobs: Promise<void>[] = [];
try {
  const first = await start();
  const cookie = first.headers.getSetCookie()[0].split(";")[0];
  const order = (await first.json()) as { id: string };
  for (let i = 0; i < viewers; i += 25) {
    await Promise.all(
      Array.from({ length: Math.min(25, viewers - i) }, async () => {
        const stream = await fetch(origin + "/orders/" + order.id + "/events", {
          headers: { Cookie: cookie },
          signal: cancel.signal,
        });
        if (!stream.ok) throw Error("Stream failed");
        const reader = stream.body!.getReader();
        void (async () => {
          try {
            while (!(await reader.read()).done) {
              /* drain stream */
            }
          } catch {
            if (!cancel.signal.aborted) failures++;
          }
        })();
      }),
    );
  }
  const begin = performance.now();
  for (let n = 0; n < seconds * rate; n++) {
    await delay(Math.max(0, begin + (n * 1000) / rate - performance.now()));
    jobs.push(
      (async () => {
        const t = performance.now();
        try {
          const r = await start();
          await r.arrayBuffer();
          if (!r.ok) failures++;
          latencies.push(performance.now() - t);
        } catch {
          failures++;
        }
      })(),
    );
  }
  await Promise.all(jobs);
  latencies.sort((a, b) => a - b);
  const p95 = latencies[Math.floor(latencies.length * 0.95)];
  console.log(
    JSON.stringify(
      {
        seconds,
        viewers,
        orders: latencies.length,
        failures,
        p95_ms: p95,
        runtime: process.version,
        provider: "fixture",
      },
      null,
      2,
    ),
  );
  if (failures || p95 >= 400) process.exitCode = 1;
} finally {
  cancel.abort();
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
  await pool.end();
  await pg.stop();
}
