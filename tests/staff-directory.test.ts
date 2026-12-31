import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { createDirectory, directoryConfig, guidBytes, normalizeGuid, escapeFilter } from "../scripts/lib/staff-directory.mjs";

const mocks = vi.hoisted(() => ({ bind: vi.fn(), search: vi.fn(), unbind: vi.fn(), options: vi.fn() }));
vi.mock("ldapts", () => ({ Client: class {
  constructor(options: unknown) { mocks.options(options); }
  bind = mocks.bind; search = mocks.search; unbind = mocks.unbind;
} }));
const guid = "00112233-4455-6677-8899-aabbccddeeff";
const coordinator = "00112233-4455-6677-8899-aabbccddee01";
const warehouse = "00112233-4455-6677-8899-aabbccddee02";
let temp: string, password: string;
let config: NonNullable<ReturnType<typeof directoryConfig>>;
beforeAll(async () => {
  temp = await mkdtemp(path.join(tmpdir(), "meridian-directory-"));
  password = randomBytes(24).toString("hex");
  await writeFile(path.join(temp, "password"), password, { mode: 0o600 });
  await writeFile(path.join(temp, "ca"), "public-test-ca");
  config = directoryConfig({ STAFF_DIRECTORY_CHECK_ENABLED: "true", STAFF_LDAPS_URL: "ldaps://dc.example:636",
    STAFF_LDAP_BIND_DN: "CN=ReadOnly,DC=example", STAFF_LDAP_PASSWORD_FILE: path.join(temp, "password"),
    STAFF_LDAP_CA_FILE: path.join(temp, "ca"), STAFF_LDAP_USERS_DN: "OU=Staff,DC=example", STAFF_LDAP_BASE_DN: "DC=example",
    STAFF_LDAP_COORDINATOR_DN: "CN=GG-Rental-Staff,DC=example", STAFF_LDAP_WAREHOUSE_DN: "CN=GG-Warehouse,DC=example" })!;
});
afterAll(async () => { if (temp?.startsWith(path.join(tmpdir(), "meridian-directory-"))) await rm(temp, { recursive: true }); });
const result = (entries: object[]) => ({ searchEntries: entries, searchReferences: [] });
const user = () => ({ dn: "CN=Some*(User),OU=Staff,DC=example", objectGUID: guidBytes(guid), userAccountControl: "512" });
const group = (name: string, guid: string) => ({ dn: `CN=${name},DC=example`, objectGUID: guidBytes(guid), sAMAccountName: name });
beforeEach(() => {
  vi.clearAllMocks(); mocks.search.mockReset(); mocks.bind.mockReset().mockResolvedValue(undefined);
  mocks.unbind.mockReset().mockResolvedValue(undefined);
  mocks.search.mockResolvedValueOnce(result([user()]))
    .mockResolvedValueOnce(result([group("GG-Rental-Staff", coordinator)]))
    .mockResolvedValueOnce(result([group("GG-Warehouse", warehouse)]))
    .mockResolvedValueOnce(result([group("GG-Warehouse", warehouse)]))
    .mockResolvedValueOnce(result([user()]));
});

describe("certificate-validated AD lookup", () => {
  it("uses strict LDAPS, a dedicated CA, bounded timeouts and binary GUID lookup", async () => {
    expect(await createDirectory(config).lookup(guid)).toEqual({ guid, groups: ["GG-Warehouse"], enabled: true });
    expect(mocks.options).toHaveBeenCalledWith(expect.objectContaining({ url: "ldaps://dc.example:636", timeout: 5000,
      connectTimeout: 5000, tlsOptions: { ca: Buffer.from("public-test-ca"), servername: "dc.example", rejectUnauthorized: true, minVersion: "TLSv1.2" } }));
    expect(mocks.search.mock.calls[0][1]).toMatchObject({ scope: "one", filter: "(&(objectClass=user)(objectGUID=\\33\\22\\11\\00\\55\\44\\77\\66\\88\\99\\aa\\bb\\cc\\dd\\ee\\ff))" });
    expect(mocks.search.mock.calls[3][1].filter).toContain("member:1.2.840.113556.1.4.1941:=CN=Some\\2a\\28User\\29");
    expect(mocks.bind).toHaveBeenCalledWith(config.bindDN, password);
    expect(mocks.unbind).toHaveBeenCalled();
  });
  it("rejects plaintext or disabled verification configurations", () => {
    expect(directoryConfig({})).toBeNull();
    expect(() => directoryConfig({ STAFF_DIRECTORY_CHECK_ENABLED: "true" })).toThrow();
    const base = { STAFF_DIRECTORY_CHECK_ENABLED: "true", STAFF_LDAPS_URL: "ldap://dc.example", STAFF_LDAP_BIND_DN: "a",
      STAFF_LDAP_PASSWORD_FILE: "x", STAFF_LDAP_CA_FILE: "y", STAFF_LDAP_USERS_DN: "u", STAFF_LDAP_BASE_DN: "b",
      STAFF_LDAP_COORDINATOR_DN: "c", STAFF_LDAP_WAREHOUSE_DN: "w" };
    expect(() => directoryConfig(base)).toThrow();
    expect(() => directoryConfig({ ...base, STAFF_LDAPS_URL: "ldaps://dc.example", NODE_TLS_REJECT_UNAUTHORIZED: "0" })).toThrow();
  });
  it("does not infer a role from email/name or an unresolvable GUID", async () => {
    mocks.search.mockReset().mockResolvedValue(result([]));
    await expect(createDirectory(config).lookup(guid)).rejects.toThrow("incomplete_user_lookup");
    expect(mocks.search.mock.calls[0][1].filter).not.toMatch(/mail|displayName/);
  });
  it.each(["timeout", "bind failure", "TLS failure"])("returns a safe failure on %s", async () => {
    mocks.bind.mockRejectedValue(new Error(`private credential ${password}`));
    await expect(createDirectory(config).lookup(guid)).rejects.toThrow("directory_bind_failed");
    expect(mocks.search).not.toHaveBeenCalled();
  });
  it.each([
    { searchEntries: [user()], searchReferences: ["ldaps://other.example"] },
    { searchEntries: [user()] },
    result([user(), user()]),
    result([{ ...user(), "memberOf;range=0-1499": ["hidden"] }]),
    result([{ dn: "CN=user", userAccountControl: "512" }]),
    result([{ ...user(), objectGUID: guidBytes(coordinator) }]),
    result([{ ...user(), userAccountControl: undefined }]),
  ])("rejects incomplete/referral/ambiguous user results", async (incomplete) => {
    mocks.search.mockReset().mockResolvedValue(incomplete);
    await expect(createDirectory(config).lookup(guid)).rejects.toThrow();
  });
  it("requires readable supported groups before accepting no membership", async () => {
    mocks.search.mockReset().mockResolvedValueOnce(result([user()])).mockResolvedValueOnce(result([]));
    await expect(createDirectory(config).lookup(guid)).rejects.toThrow("incomplete_group_lookup");
  });
  it("accepts a complete no-membership result as confirmed ineligibility", async () => {
    mocks.search.mockReset().mockResolvedValueOnce(result([user()]))
      .mockResolvedValueOnce(result([group("GG-Rental-Staff", coordinator)]))
      .mockResolvedValueOnce(result([group("GG-Warehouse", warehouse)])).mockResolvedValueOnce(result([]))
      .mockResolvedValueOnce(result([user()]));
    expect(await createDirectory(config).lookup(guid)).toEqual({ guid, groups: [], enabled: true });
  });
  it("handles missing memberOf without guessing: membership is evaluated by AD recursively", async () => {
    await createDirectory(config).lookup(guid);
    expect(mocks.search.mock.calls[3][1].scope).toBe("sub");
    expect(mocks.search.mock.calls[3][1].filter).toContain("1.2.840.113556.1.4.1941");
  });
  it("treats a user disappearing during lookup as incomplete, not loss of membership", async () => {
    mocks.search.mockReset().mockResolvedValueOnce(result([user()]))
      .mockResolvedValueOnce(result([group("GG-Rental-Staff", coordinator)]))
      .mockResolvedValueOnce(result([group("GG-Warehouse", warehouse)])).mockResolvedValueOnce(result([]))
      .mockResolvedValueOnce(result([]));
    await expect(createDirectory(config).lookup(guid)).rejects.toThrow("incomplete_user_lookup");
  });
  it("normalizes textual GUIDs but rejects base64, missing and zero claims", () => {
    expect(normalizeGuid(guid.toUpperCase())).toBe(guid);
    for (const invalid of ["", undefined, "not-a-guid", "00000000-0000-0000-0000-000000000000", Buffer.alloc(16).toString("base64")]) expect(normalizeGuid(invalid)).toBeNull();
    expect(escapeFilter("*)(mail=*)")).toBe("\\2a\\29\\28mail=\\2a\\29");
  });
});
