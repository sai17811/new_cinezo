import { Queue, Worker } from "bullmq";
import { pool } from "../../db/src/index";
// The database cursor is authoritative. A queue failure leaves the outbox row eligible.
export function startOutbox(url: string) {
  const u = new URL(url),
    connection = {
      host: u.hostname,
      port: Number(u.port || 6379),
      username: u.username || undefined,
      password: decodeURIComponent(u.password) || undefined,
      tls: u.protocol === "rediss:" ? {} : undefined,
    };
  const queue = new Queue("cinezo-order-events", { connection });
  const worker = new Worker(
    "cinezo-order-events",
    async (job) => {
      await pool.query("select pg_notify('cinezo_events',$1)", [
        String(job.data.event),
      ]);
      await pool.query(
        "update event_outbox set published=now() where event_id=$1 and published is null",
        [job.data.event],
      );
    },
    { connection, concurrency: 4 },
  );
  worker.on("error", () => console.error("Order event queue unavailable"));
  queue.on("error", () => console.error("Order event publisher unavailable"));
  return {
    async publish() {
      const rows = (
        await pool.query(
          "select event_id from event_outbox where published is null order by event_id limit 64",
        )
      ).rows;
      for (const r of rows)
        await queue.add(
          "order-event",
          { event: r.event_id },
          {
            jobId: "event-" + r.event_id,
            attempts: 6,
            backoff: { type: "exponential", delay: 1000 },
            removeOnComplete: 1000,
          },
        );
    },
    async close() {
      await worker.close();
      await queue.close();
    },
  };
}
