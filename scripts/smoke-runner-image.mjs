// Build/test an isolated runner image. No runtime env files, credentials, mounts,
// LDAP connections, web server, running application containers or timers involved.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const engine = args.shift();
const image = args.shift();
const build = args.length === 1 && args[0] === "--build";
if (!["podman", "docker"].includes(engine) || !image || image.startsWith("-") || (args.length && !build)) {
  console.error("Usage: node scripts/smoke-runner-image.mjs <podman|docker> <image> [--build]");
  process.exit(2);
}
const cwd = path.resolve(import.meta.dirname, "..");
const lock = JSON.parse(readFileSync(path.join(cwd, "package-lock.json"), "utf8"));
const versions = Object.fromEntries(["ldapts", "strict-event-emitter-types"].map((name) => [name, lock.packages[`node_modules/${name}`].version]));
function run(command, input) {
  const result = spawnSync(engine, command, { cwd, input, encoding: "utf8", stdio: [input ? "pipe" : "inherit", "inherit", "inherit"], shell: false });
  if (result.error) { console.error("Could not execute the local container engine."); process.exit(1); }
  if (result.status !== 0) process.exit(result.status ?? 1);
}
if (build) run(["build", "--target", "runner", "-t", image, "."]);

const checks = [
  ["commonjs", `
    const assert = require("node:assert/strict");
    const fs = require("node:fs");
    const path = require("node:path");
    const { Client } = require("ldapts");
    assert.equal(typeof Client, "function");
    for (const [name, version] of Object.entries(${JSON.stringify(versions)})) {
      const manifest = JSON.parse(fs.readFileSync(path.join("/app/node_modules", name, "package.json"), "utf8"));
      assert.equal(manifest.version, version);
    }
    for (const [pkg, files] of Object.entries({
      ldapts: ["package.json", "dist/index.cjs", "dist/index.mjs", "src/Client.ts"],
      "strict-event-emitter-types": ["package.json", "types/src/index.d.ts"]
    })) for (const file of files) assert.ok(fs.statSync(path.join("/app/node_modules", pkg, file)).isFile());
    console.log('PASS: require("ldapts") and complete package payloads');
  `],
  ["module", `
    import assert from "node:assert/strict";
    const { Client } = await import("ldapts");
    assert.equal(typeof Client, "function");
    console.log('PASS: ESM import("ldapts")');
  `],
];
for (const [type, input] of checks) run(["run", "--rm", "-i", "--pull=never", "--network", "none", "--read-only", "--user", "1000:1000",
  "--workdir", "/app", "--entrypoint", "node", image, `--input-type=${type}`], input);
console.log("Runner image LDAP packaging smoke test passed.");
