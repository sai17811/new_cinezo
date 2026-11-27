/** Server-sent event helper with cursor validation and connection cleanup. */
import type { Request, Response } from "express";
import { Problem } from "../../../../packages/core/src/commerce";
export function startStream(
  req: Request,
  res: Response,
  read: (cursor: string) => Promise<{ id: string; action: string }[]>,
) {
  let cursor = req.get("Last-Event-ID") ?? "0";
  if (!/^\d{1,18}$/.test(cursor))
    throw new Problem(400, "Invalid event cursor");
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  res.write(": connected\n\n");
  let running = false;
  const timer = setInterval(async () => {
    if (running || res.destroyed) return;
    running = true;
    try {
      for (const entry of await read(cursor)) {
        if (res.destroyed) break;
        cursor = entry.id;
        res.write(
          "id: " +
            cursor +
            "\ndata: " +
            JSON.stringify({ action: entry.action }) +
            "\n\n",
        );
      }
    } catch {
      res.end();
    } finally {
      running = false;
    }
  }, 2000);
  const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 20000);
  res.on("close", () => {
    clearInterval(timer);
    clearInterval(heartbeat);
  });
}
