import { validateReleaseConfiguration } from "../../../scripts/release-preflight.mjs";
import { createApp } from "./app";
import { migrate, pool } from "../../../packages/db/src/index";
async function main() {
  const releaseErrors = validateReleaseConfiguration();
  if (releaseErrors.length) throw Error(releaseErrors.join("; "));
  const app = createApp();
  if (process.env.APP_ENV === "local") await migrate();
  const server = app.listen(
    Number(process.env.PORT ?? 3100),
    process.env.BIND_HOST ?? "127.0.0.1",
  );
  const stop = () => server.close(() => void pool.end());
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
