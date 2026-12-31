import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "node:tls";
import type { Socket } from "node:net";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { createDirectory } from "../scripts/lib/staff-directory.mjs";

let temp: string;
const openssl = process.platform === "win32" ? "C:/Program Files/Git/usr/bin/openssl.exe" : "openssl";
beforeAll(async () => {
  temp = await mkdtemp(path.join(tmpdir(), "meridian-directory-tls-"));
  // Keys/passwords exist only in this temporary test directory, never fixtures or output.
  for (const name of ["localhost", "other.example"]) execFileSync(openssl, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", `/CN=${name}`, "-addext", `subjectAltName=DNS:${name}`,
    "-keyout", path.join(temp, `${name}.key`), "-out", path.join(temp, `${name}.crt`)], { stdio: "ignore" });
  await writeFile(path.join(temp, "password"), randomBytes(24).toString("hex"), { mode: 0o600 });
});
afterAll(async () => { if (temp?.startsWith(path.join(tmpdir(), "meridian-directory-tls-"))) await rm(temp, { recursive: true }); });

describe("real LDAPts TLS rejection on local sockets", () => {
  it.each([
    ["untrusted CA", "localhost", "other.example"],
    ["wrong hostname", "other.example", "other.example"],
  ])("rejects %s before sending LDAP bind credentials", async (_reason, serverName, caName) => {
    let tcp = 0, secured = 0;
    const sockets = new Set<Socket>();
    const server = createServer({ key: await readFile(path.join(temp, `${serverName}.key`)), cert: await readFile(path.join(temp, `${serverName}.crt`)) },
      (socket) => { secured++; socket.destroy(); });
    server.on("tlsClientError", () => {});
    server.on("connection", (socket) => { tcp++; sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No test port");
      const directory = createDirectory({ url: `ldaps://localhost:${address.port}`, hostname: "localhost", bindDN: "CN=ReadOnly,DC=example",
        passwordFile: path.join(temp, "password"), caFile: path.join(temp, `${caName}.crt`),
        usersDN: "OU=Staff,DC=example", baseDN: "DC=example", groups: [["CN=GG-Warehouse,DC=example", "GG-Warehouse"]] });
      await expect(directory.lookup("00112233-4455-6677-8899-aabbccddeeff")).rejects.toThrow("directory_bind_failed");
      expect(tcp).toBeGreaterThan(0);
      expect(secured).toBe(0);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close((e) => e ? reject(e) : resolve()));
    }
  });
});
