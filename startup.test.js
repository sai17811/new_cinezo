const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");

test("production refuses checkout without gateway configuration", () => {
  const result = spawnSync(process.execPath, ["-e", "require('./server')"], {
    env: {NODE_ENV: "production", APP_ENV: "local", PAYMENTS_MODE: "demo", DB_PATH: ":memory:"},
    encoding: "utf8"
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Configure gateway credentials/);
});
