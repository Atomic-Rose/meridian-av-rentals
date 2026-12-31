import { describe, expect, it, vi } from "vitest";
import { keycloakConfig, staffAuthPolicy, staffRole, staffSessionAllowed } from "@/lib/staff-auth";
import type { Db } from "@/db/pool";
import type { StaffCallbackTransaction } from "@/lib/staff-callback";

const issuer = "https://identity.example/realms/staff";
function setup(role = "coordinator") {
  const query = vi.fn().mockResolvedValue({ rows: [{ id: "staff-one", role }], rowCount: 1 });
  const db = { query } as unknown as Db;
  const scope = { identity: { userId: "staff-one", issuer, subject: "subject-one", role } };
  const callback = { current: () => scope, currentDb: () => db } as unknown as StaffCallbackTransaction;
  const policy = staffAuthPolicy(db, issuer, callback);
  const ctx = { path: "/callback/:id", params: { id: "keycloak" }, context: {} };
  const data = { user: { id: "staff-one" }, source: { action: "sign-in", method: "oauth", oauth: { providerId: "keycloak", profile: { sub: "subject-one", groups: ["GG-Rental-Staff"] } } } };
  return { query, db, policy, ctx, data };
}
// Exercise the actual Better Auth hook contracts with minimal endpoint contexts.
type ValidationArgs = Parameters<ReturnType<typeof staffAuthPolicy>["validateUserInfo"]>;
type SessionArgs = Parameters<NonNullable<ReturnType<typeof staffAuthPolicy>["beforeSession"]>>;
function validate(s: ReturnType<typeof setup>) {
  return s.policy.validateUserInfo(s.data as ValidationArgs[0], s.ctx as unknown as ValidationArgs[1]);
}
function session(s: ReturnType<typeof setup>, ctx = s.ctx, userId = "staff-one") {
  return s.policy.beforeSession!({ userId } as SessionArgs[0], ctx as unknown as SessionArgs[1]);
}

describe("staff group policy", () => {
  it.each([
    [["GG-Rental-Staff"], "coordinator"], [["GG-Warehouse"], "warehouse"],
    [["GG-Rental-Staff", "GG-Rental-Managers"], "coordinator"],
    [["GG-Rental-Managers"], null], [["GG-Rental-Staff", "GG-Warehouse"], null],
    [[], null], [undefined, null], [["/GG-Rental-Staff"], null], [[1, "GG-Rental-Staff"], null],
  ])("maps %j to %s", (groups, role) => expect(staffRole(groups)).toBe(role));
  it("fails closed on partial runtime configuration", () => {
    expect(keycloakConfig({})).toBeNull();
    expect(() => keycloakConfig({ KEYCLOAK_ISSUER: issuer })).toThrow();
  });
});

describe("new staff sign-ins", () => {
  it("marks only the validated callback's session and consumes the proof", async () => {
    const s = setup();
    expect(await validate(s)).toBeUndefined();
    expect(s.query).toHaveBeenCalledWith(expect.stringContaining("a.issuer = $2"), ["subject-one", issuer]);
    expect(await session(s)).toMatchObject({ data: { staffIssuer: issuer, staffSubject: "subject-one", staffRole: "coordinator" } });
    expect(await session(s)).toBe(false);
  });
  it("does not share proof between simultaneous requests or users", async () => {
    const s = setup();
    await validate(s);
    expect(await session(s, { ...s.ctx, context: {} })).toBe(false);
    expect(await session(s, s.ctx, "someone-else")).toBe(false);
  });
  it.each(["create-user", "link-account"])("denies %s even with matching email and groups", async (action) => {
    const s = setup(); s.data.source.action = action;
    expect(await validate(s)).toEqual({ error: "staff_access_denied" });
  });
  it("denies noncallback and client ID-token sign-in", async () => {
    const s = setup(); s.ctx.path = "/sign-in/social";
    expect(await validate(s)).toEqual({ error: "staff_access_denied" });
  });
  it("rejects a callback without the verified provisioning scope", async () => {
    const s = setup();
    s.policy = staffAuthPolicy(s.db, issuer);
    expect(await validate(s)).toEqual({ error: "staff_access_denied" });
    expect(s.query).not.toHaveBeenCalled();
  });
  it("denies unsupported, ambiguous and unprepared group changes", async () => {
    for (const groups of [["GG-Rental-Managers"], ["GG-Rental-Staff", "GG-Warehouse"], ["GG-Warehouse"], []]) {
      const s = setup(); s.data.source.oauth.profile.groups = groups;
      expect(await validate(s)).toEqual({ error: "staff_access_denied" });
      expect(await session(s)).toBe(false);
    }
  });
  it("denies unknown subjects and account owner mismatches", async () => {
    for (const rows of [[], [{ id: "different-user", role: "coordinator" }]]) {
      const s = setup(); s.query.mockResolvedValue({ rows });
      expect(await validate(s)).toEqual({ error: "staff_access_denied" });
    }
  });
  it("denies seeded staff password sessions and permits customer password sessions", async () => {
    expect(await session(setup())).toBe(false);
    expect(await session(setup("warehouse"))).toBe(false);
    expect(await session(setup("customer"))).toMatchObject({ data: { staffIssuer: null, staffSubject: null } });
  });
});

describe("existing sessions", () => {
  it("requires a marked, unexpired session and its exact current account binding and role", async () => {
    const s = setup();
    s.query.mockResolvedValue({ rowCount: 0 });
    expect(await staffSessionAllowed(s.db, issuer, "staff-one", "old-password-session", "coordinator")).toBe(false);
    expect(s.query).toHaveBeenCalledWith(expect.stringContaining("a.account_id = s.staff_subject"), ["old-password-session", "staff-one", issuer, "coordinator"]);
    s.query.mockResolvedValue({ rowCount: 1 });
    expect(await staffSessionAllowed(s.db, issuer, "staff-one", "oidc-session", "coordinator")).toBe(true);
  });
  it("keeps customer access and unconfigured local demo behavior", async () => {
    const s = setup();
    expect(await staffSessionAllowed(s.db, issuer, "customer", "session", "customer")).toBe(true);
    expect(await staffSessionAllowed(s.db, undefined, "staff", "session", "warehouse")).toBe(true);
    expect(s.query).not.toHaveBeenCalled();
  });
});
