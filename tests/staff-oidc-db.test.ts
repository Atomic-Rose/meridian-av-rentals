import { randomBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { betterAuth } from "better-auth";
import { auth as baseAuth } from "@/lib/auth";
import { pool } from "@/db/pool";
import { staffAuthPolicy, staffSessionAllowed } from "@/lib/staff-auth";
import { reset } from "../scripts/reset.mjs";
import { provisionStaff } from "../scripts/provision-staff.mjs";

const issuer = "https://identity.example/realms/staff";
const identities = [
  { id: "oidc-coordinator", name: "Coordinator", email: "coordinator@example.test", issuer, subject: "coordinator-subject", role: "coordinator" },
  { id: "oidc-warehouse", name: "Warehouse", email: "warehouse@example.test", issuer, subject: "warehouse-subject", role: "warehouse" },
];

beforeEach(async () => {
  await reset(process.env.DATABASE_URL, { log: () => {} });
  process.env.KEYCLOAK_ISSUER = issuer;
  await provisionStaff(identities);
});
afterAll(async () => { delete process.env.KEYCLOAK_ISSUER; await pool.end(); });

// A test provider exercises Better Auth's real state/cookie/callback/session
// pipeline without storing token fixtures or contacting an IdP. Signature,
// discovery, nonce and MFA verification remain live-Keycloak acceptance checks.
async function callback(groups: string[], subject = "coordinator-subject", email = "coordinator@example.test", requestSignUp = false) {
  const policy = staffAuthPolicy(pool, issuer);
  const auth = betterAuth({
    ...baseAuth.options,
    secret: randomBytes(32).toString("hex"),
    baseURL: "http://localhost:3000",
    user: { ...baseAuth.options.user, validateUserInfo: policy.validateUserInfo },
    databaseHooks: { session: { create: { before: policy.beforeSession } } },
    plugins: [{
      id: "test-provider",
      init: () => ({ context: { socialProviders: [{
        id: "keycloak", name: "Test identity boundary", options: { disableSignUp: true },
        disableImplicitSignUp: true,
        accountSubject: ({ profile }: { profile: object }) => String((profile as { sub: string }).sub),
        createAuthorizationURL: async ({ state }: { state: string }) => new URL(`https://identity.example/auth?state=${state}`),
        validateAuthorizationCode: async () => ({}),
        getUserInfo: async () => ({
          user: { email, name: "Staff", emailVerified: false },
          data: { sub: subject, email, groups },
        }),
      }] } }),
    }],
  });
  const start = await auth.api.signInSocial({
    body: { provider: "keycloak", callbackURL: "/staff/rentals", errorCallbackURL: "/sign-in?staffError=1", requestSignUp },
    asResponse: true,
  });
  const { url } = await start.json();
  const state = new URL(url).searchParams.get("state")!;
  const cookie = start.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  return auth.handler(new Request(`http://localhost:3000/api/auth/callback/keycloak?code=test-code&state=${encodeURIComponent(state)}`, { headers: { cookie } }));
}

describe("provisioned staff through Better Auth 1.7.30", () => {
  it("provisions twice without changing existing accounts or rentals", async () => {
    await provisionStaff(identities);
    expect((await pool.query("SELECT count(*)::int AS n FROM auth_accounts WHERE provider_id = 'keycloak'")).rows[0].n).toBe(2);
    expect((await pool.query("SELECT count(*)::int AS n FROM rentals WHERE id = 1042")).rows[0].n).toBe(1);
    expect((await pool.query("SELECT count(*)::int AS n FROM app_users WHERE role = 'customer'")).rows[0].n).toBe(3);
  });
  it("rejects reassignment and rolls back the whole provisioning transaction", async () => {
    await expect(provisionStaff([{ ...identities[0], subject: "new-subject" }, identities[1]])).rejects.toThrow("conflicts");
    expect((await pool.query("SELECT account_id FROM auth_accounts WHERE user_id = 'oidc-coordinator'")).rows[0].account_id).toBe("coordinator-subject");
  });
  it("issues and marks the current callback session even with email_verified false", async () => {
    const response = await callback(["GG-Rental-Staff"]);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain("/staff/rentals");
    const { rows } = await pool.query("SELECT id, staff_issuer, staff_subject, staff_role FROM auth_sessions WHERE user_id = 'oidc-coordinator'");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ staff_issuer: issuer, staff_subject: "coordinator-subject", staff_role: "coordinator" });
    expect(await staffSessionAllowed(pool, issuer, "oidc-coordinator", rows[0].id, "coordinator")).toBe(true);
    expect((await pool.query("SELECT access_token, refresh_token, id_token FROM auth_accounts WHERE user_id = 'oidc-coordinator'")).rows[0]).toEqual({ access_token: null, refresh_token: null, id_token: null });
    await pool.query("DELETE FROM auth_sessions WHERE user_id = 'oidc-coordinator'");
    expect(await staffSessionAllowed(pool, issuer, "oidc-coordinator", rows[0].id, "coordinator")).toBe(false);
  });
  it("supports the warehouse mapping", async () => {
    expect((await callback(["GG-Warehouse"], "warehouse-subject", "warehouse@example.test")).headers.get("location")).toContain("/staff/rentals");
  });
  it.each([["GG-Rental-Managers"], ["GG-Rental-Staff", "GG-Warehouse"], ["GG-Warehouse"], []])("rejects current groups %j before issuing a session", async (...groups) => {
    const response = await callback(groups);
    expect(response.headers.get("location")).toContain("staffError=1");
    expect((await pool.query("SELECT count(*)::int AS n FROM auth_sessions")).rows[0].n).toBe(0);
  });
  it("never links an unknown subject by its matching email", async () => {
    const response = await callback(["GG-Rental-Staff"], "unknown-subject");
    expect(response.headers.get("location")).toContain("staffError=1");
    expect((await pool.query("SELECT count(*)::int AS n FROM auth_accounts WHERE account_id = 'unknown-subject'")).rows[0].n).toBe(0);
  });
  it("disables signup even when explicitly requested", async () => {
    const response = await callback(["GG-Rental-Staff"], "unprovisioned", "unprovisioned@example.test", true);
    expect(response.headers.get("location")).toContain("staffError=1");
    expect((await pool.query("SELECT count(*)::int AS n FROM app_users WHERE email = 'unprovisioned@example.test'")).rows[0].n).toBe(0);
  });
  it("denies predeployment, expired, mismatched-issuer and changed-role sessions", async () => {
    await callback(["GG-Rental-Staff"]);
    const { rows: [s] } = await pool.query("SELECT id FROM auth_sessions WHERE user_id = 'oidc-coordinator'");
    for (const sql of [
      "UPDATE auth_sessions SET staff_issuer = NULL",
      "UPDATE auth_sessions SET staff_issuer = 'https://other.example'",
      "UPDATE auth_sessions SET staff_issuer = $1, staff_role = 'warehouse'",
      "UPDATE auth_sessions SET staff_issuer = $1, staff_role = 'coordinator', created_at = now() - interval '9 hours'",
    ]) {
      await pool.query(sql, sql.includes("$1") ? [issuer] : []);
      expect(await staffSessionAllowed(pool, issuer, "oidc-coordinator", s.id, "coordinator")).toBe(false);
    }
  });
});
