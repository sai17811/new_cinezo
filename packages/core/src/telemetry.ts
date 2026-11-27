import {
  Counter,
  Histogram,
  Registry,
  collectDefaultMetrics,
} from "prom-client";
export const registry = new Registry();
collectDefaultMetrics({ register: registry, prefix: "cinezo_" });
export const latency = new Histogram({
  name: "cinezo_http_seconds",
  help: "HTTP request latency",
  labelNames: ["method", "status"],
  buckets: [0.01, 0.05, 0.1, 0.25, 0.4, 1, 5, 15],
  registers: [registry],
});
export const errors = new Counter({
  name: "cinezo_errors_total",
  help: "Unexpected service errors",
  labelNames: ["service"],
  registers: [registry],
});
export async function report(service: string, error: unknown) {
  errors.inc({ service });
  if (!process.env.SENTRY_DSN) return;
  const Sentry = await import("@sentry/node");
  if (!Sentry.isInitialized())
    Sentry.init({
      dsn: process.env.SENTRY_DSN,
      environment: process.env.APP_ENV,
      release: process.env.RELEASE,
      beforeSend(event) {
        delete event.request;
        delete event.user;
        delete event.breadcrumbs;
        delete event.extra;
        return event;
      },
    });
  Sentry.captureMessage("Unhandled " + service + " failure", {
    level: "error",
    tags: { category: error instanceof Error ? error.name : "unknown" },
  });
}
