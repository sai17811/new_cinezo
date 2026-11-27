import { validateReleaseConfiguration } from "../../../scripts/release-preflight.mjs";
import { setTimeout as delay } from "node:timers/promises";
import {
  expireOne,
  simulateMovement,
  timeoutOne,
} from "../../../packages/core/src/commerce";
import { migrate, pool } from "../../../packages/db/src/index";
import {
  fixtureMode,
  requireGateway,
  processWebhook,
  reconcilePayment,
  reconcileBasketPayment,
  submitMovement,
  reconcileMovement,
  reconcileCounterQr,
} from "../../../packages/core/src/gateway";
import { startOutbox } from "../../../packages/core/src/outbox";
import { report } from "../../../packages/core/src/telemetry";

async function main() {
  const releaseErrors = validateReleaseConfiguration();
  if (releaseErrors.length) throw Error(releaseErrors.join("; "));
  requireGateway();
  if (process.env.APP_ENV === "local") await migrate();
  const outbox = process.env.REDIS_URL
    ? startOutbox(process.env.REDIS_URL)
    : null;
  const abort = new AbortController();
  process.once("SIGTERM", () => abort.abort());
  process.once("SIGINT", () => abort.abort());
  async function loop(name: string, step: () => Promise<boolean>) {
    while (!abort.signal.aborted) {
      let worked = false;
      try {
        worked = await step();
      } catch (error) {
        void report(name, error);
        console.error("Deferred worker operation:", name);
      }
      if (!worked)
        await delay(500, undefined, { signal: abort.signal }).catch(() => {});
    }
  }
  const tasks = [
    loop("expiry", expireOne),
    loop("kitchen-timeout", timeoutOne),
  ];
  if (fixtureMode()) tasks.push(loop("fixture-money", simulateMovement));
  else
    tasks.push(
      loop("webhook", processWebhook),
      loop("payment-recovery", reconcilePayment),
      loop("cart-payment-recovery", reconcileBasketPayment),
      loop("movement-submission", submitMovement),
      loop("movement-reconciliation", reconcileMovement),
      loop("counter-qr-recovery", reconcileCounterQr),
    );
  if (outbox)
    tasks.push(
      loop("realtime-outbox", async () => {
        await outbox.publish();
        return false;
      }),
    );
  await Promise.all(tasks);
  await outbox?.close();
  await pool.end();
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
