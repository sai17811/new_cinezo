/** Stable API error response; no raw exceptions or secrets reach clients. */
import type { ErrorRequestHandler } from "express";
import { z } from "zod";
import { Problem } from "../../../../packages/core/src/commerce";
import { report } from "../../../../packages/core/src/telemetry";

export const apiErrorHandler: ErrorRequestHandler = (err: unknown, _req, res, _next) => {
  const status = err instanceof Problem ? err.status : err instanceof z.ZodError ? 400 : 500;
  if (status === 500) void report("api", err);
  res.status(status).json({
    requestId: res.get("X-Request-Id"),
    code: `HTTP_${status}`,
    retryable: status >= 500 || status === 429,
    error: err instanceof Problem ? err.message : status === 400 ? "Invalid request" : "Request failed",
  });
};
