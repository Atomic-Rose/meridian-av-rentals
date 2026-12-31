import { readFile } from "node:fs/promises";
import { Client } from "ldapts";

export class DirectoryCheckError extends Error {
  constructor(code = "directory_check_failed") { super(code); this.code = code; }
}

/** Only the canonical textual UUID from Keycloak's read-only LDAP_ID mapper. */
/** @param {unknown} value */
export function normalizeGuid(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value) ||
      /^0{8}-0{4}-0{4}-0{4}-0{12}$/.test(value)) return null;
  return value.toLowerCase();
}

/** AD's first three GUID fields are little endian; the final eight bytes are not. */
export function guidBytes(value) {
  const guid = normalizeGuid(value);
  if (!guid) throw new DirectoryCheckError("invalid_object_guid");
  const bytes = Buffer.from(guid.replaceAll("-", ""), "hex");
  bytes.subarray(0, 4).reverse(); bytes.subarray(4, 6).reverse(); bytes.subarray(6, 8).reverse();
  return bytes;
}

export function escapeFilter(value) {
  return value.replace(/[\\*()\0]/g, (c) => `\\${c.charCodeAt(0).toString(16).padStart(2, "0")}`);
}

/** @param {Record<string,string|undefined>} env */
export function directoryConfig(env = process.env) {
  if (env.STAFF_DIRECTORY_CHECK_ENABLED !== "true") {
    if (env.STAFF_DIRECTORY_CHECK_ENABLED && env.STAFF_DIRECTORY_CHECK_ENABLED !== "false") throw new DirectoryCheckError("invalid_configuration");
    return null;
  }
  const required = ["STAFF_LDAPS_URL", "STAFF_LDAP_BIND_DN", "STAFF_LDAP_PASSWORD_FILE", "STAFF_LDAP_CA_FILE",
    "STAFF_LDAP_USERS_DN", "STAFF_LDAP_BASE_DN", "STAFF_LDAP_COORDINATOR_DN", "STAFF_LDAP_WAREHOUSE_DN"];
  if (required.some((key) => !env[key])) throw new DirectoryCheckError("invalid_configuration");
  let url;
  try { url = new URL(env.STAFF_LDAPS_URL); }
  catch { throw new DirectoryCheckError("invalid_configuration"); }
  if (url.protocol !== "ldaps:" || (url.port && url.port !== "636") || url.username || url.password || url.search || url.hash ||
      (url.pathname && url.pathname !== "/") || env.NODE_TLS_REJECT_UNAUTHORIZED === "0") throw new DirectoryCheckError("invalid_configuration");
  if (env.STAFF_LDAP_COORDINATOR_DN.toLowerCase() === env.STAFF_LDAP_WAREHOUSE_DN.toLowerCase()) throw new DirectoryCheckError("invalid_configuration");
  return {
    url: url.href, hostname: url.hostname, bindDN: env.STAFF_LDAP_BIND_DN,
    passwordFile: env.STAFF_LDAP_PASSWORD_FILE, caFile: env.STAFF_LDAP_CA_FILE,
    usersDN: env.STAFF_LDAP_USERS_DN, baseDN: env.STAFF_LDAP_BASE_DN,
    groups: [[env.STAFF_LDAP_COORDINATOR_DN, "GG-Rental-Staff"], [env.STAFF_LDAP_WAREHOUSE_DN, "GG-Warehouse"]],
  };
}

function attribute(entry, name) {
  const key = Object.keys(entry).find((key) => key.toLowerCase() === name.toLowerCase());
  return key ? entry[key] : undefined;
}
function one(value) {
  if (Array.isArray(value)) return value.length === 1 ? value[0] : undefined;
  return value;
}
function complete(result) {
  if (!Array.isArray(result.searchEntries) || !Array.isArray(result.searchReferences) || result.searchReferences.length ||
      result.searchEntries.some((e) => Object.keys(e).some((k) => /;range=/i.test(k)))) throw new DirectoryCheckError("incomplete_lookup");
  return result.searchEntries;
}

/** Injectable transport for local tests. Never follows referrals or falls back to plaintext. */
export function createDirectory(config, makeClient = (options) => new Client(options)) {
  return {
    async lookup(objectGuid) {
      const bytes = guidBytes(objectGuid);
      let client;
      try {
        const [ca, secretFile] = await Promise.all([readFile(config.caFile), readFile(config.passwordFile, "utf8")]);
        const password = secretFile.replace(/\r?\n$/, "");
        if (!password || /[\r\n\0]/.test(password)) throw new DirectoryCheckError("invalid_credentials_file");
        client = makeClient({ url: config.url, timeout: 5000, connectTimeout: 5000, autoRebind: true,
          tlsOptions: { ca, servername: config.hostname, rejectUnauthorized: true, minVersion: "TLSv1.2" } });
        try { await client.bind(config.bindDN, password); }
        catch { throw new DirectoryCheckError("directory_bind_failed"); }
        const search = async (base, filter, scope = "base", attributes = ["objectGUID", "sAMAccountName"]) => complete(await client.search(base, {
          scope, filter, attributes, explicitBufferAttributes: ["objectGUID"], sizeLimit: 3, timeLimit: 5, paged: false,
        }));
        const escapedGuid = [...bytes].map((b) => `\\${b.toString(16).padStart(2, "0")}`).join("");
        const users = await search(config.usersDN, `(&(objectClass=user)(objectGUID=${escapedGuid}))`, "one",
          ["objectGUID", "userAccountControl"]);
        if (users.length !== 1 || typeof users[0].dn !== "string" || !users[0].dn ||
            !Buffer.isBuffer(one(attribute(users[0], "objectGUID"))) || !one(attribute(users[0], "objectGUID")).equals(bytes)) throw new DirectoryCheckError("incomplete_user_lookup");
        const control = one(attribute(users[0], "userAccountControl"));
        if (typeof control !== "string" || !/^\d+$/.test(control) || !Number.isSafeInteger(Number(control))) throw new DirectoryCheckError("incomplete_user_lookup");

        // Verify both configured role groups exist and are readable before
        // interpreting an empty membership search as loss of authorization.
        const groupGuids = new Map();
        for (const [dn, name] of config.groups) {
          const entries = await search(dn, "(objectClass=group)");
          const groupGuid = entries.length === 1 && one(attribute(entries[0], "objectGUID"));
          if (!Buffer.isBuffer(groupGuid) || groupGuid.length !== 16 || one(attribute(entries[0], "sAMAccountName")) !== name) throw new DirectoryCheckError("incomplete_group_lookup");
          groupGuids.set(groupGuid.toString("hex"), name);
        }
        const selected = config.groups.map(([dn]) => `(distinguishedName=${escapeFilter(dn)})`).join("");
        const memberships = await search(config.baseDN,
          `(&(objectClass=group)(|${selected})(member:1.2.840.113556.1.4.1941:=${escapeFilter(users[0].dn)}))`, "sub");
        const groups = [];
        for (const entry of memberships) {
          const guid = one(attribute(entry, "objectGUID"));
          const name = Buffer.isBuffer(guid) && groupGuids.get(guid.toString("hex"));
          if (!name || one(attribute(entry, "sAMAccountName")) !== name || groups.includes(name)) throw new DirectoryCheckError("incomplete_group_lookup");
          groups.push(name);
        }
        // A deletion, move or rename during the multi-operation lookup is not
        // evidence of group loss for the original object. Retry it next run.
        const again = await search(config.usersDN, `(&(objectClass=user)(objectGUID=${escapedGuid}))`, "one",
          ["objectGUID", "userAccountControl"]);
        if (again.length !== 1 || typeof again[0].dn !== "string" || again[0].dn.toLowerCase() !== users[0].dn.toLowerCase() ||
            !Buffer.isBuffer(one(attribute(again[0], "objectGUID"))) || !one(attribute(again[0], "objectGUID")).equals(bytes) ||
            one(attribute(again[0], "userAccountControl")) !== control) throw new DirectoryCheckError("incomplete_user_lookup");
        return { guid: normalizeGuid(objectGuid), groups, enabled: (Number(control) & 2) === 0 };
      } catch (error) {
        if (error instanceof DirectoryCheckError) throw error;
        throw new DirectoryCheckError("directory_transport_or_lookup_failed");
      } finally { await client?.unbind().catch(() => {}); }
    },
  };
}

/** @param {Record<string,string|undefined>} env */
export function directoryFromEnv(env = process.env) {
  const config = directoryConfig(env);
  return config ? createDirectory(config) : null;
}
