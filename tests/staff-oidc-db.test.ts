import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { betterAuth } from "better-auth";
import { Pool } from "pg";
import { auth as baseAuth } from "@/lib/auth";
import { pool } from "@/db/pool";
import { staffAuthPolicy, staffSessionAllowed, type StaffDirectory } from "@/lib/staff-auth";
import { staffCallbackTransaction } from "@/lib/staff-callback";
import { reset } from "../scripts/reset.mjs";
import { provisionStaff } from "../scripts/provision-staff.mjs";
import { DEMO_PASSWORD } from "../scripts/seed.mjs";
import { checkStaffSessions } from "../scripts/lib/staff-session-check.mjs";
import { DirectoryCheckError } from "../scripts/lib/staff-directory.mjs";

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

// Substitute only the IdP boundary. Real Better Auth state/cookies, callbacks,
// account lookups, hooks, transactions and session writes run unchanged.
// Discovery/JWKS, nonce, PKCE and AD/MFA require live acceptance.
function fixture(options: {
  subject?: string; email?: string; groups?: unknown; name?: string;
  verifiedIssuer?: string; verifiedSubject?: string; failSession?: boolean; failAfterSession?: boolean;
  directory?: StaffDirectory; adGuid?: string; verifiedAdGuid?: string; onUserInfo?: () => void;
} = {}, dbPool = pool) {
  const { subject = "new-subject", email = "new.staff@example.test", groups = ["GG-Warehouse"], name = "New Staff" } = options;
  const callback = staffCallbackTransaction(dbPool);
  const policy = staffAuthPolicy(dbPool, issuer, callback, options.directory);
  const profile = { sub: subject, email, name, groups, email_verified: false, ad_object_guid: options.adGuid };
  const userInfo = async () => {
    options.onUserInfo?.();
    const accepted = await policy.prepareIdentity(profile, {
      issuer: options.verifiedIssuer ?? issuer, subject: options.verifiedSubject ?? subject,
      adObjectGuid: options.verifiedAdGuid ?? options.adGuid,
    });
    return accepted ? { user: { email: profile.email, name: profile.name, emailVerified: false }, data: profile } : null;
  };
  const auth = betterAuth({
    ...baseAuth.options,
    database: callback.database,
    secret: randomBytes(32).toString("hex"),
    baseURL: "http://localhost:3000",
    user: { ...baseAuth.options.user, validateUserInfo: policy.validateUserInfo },
    databaseHooks: { session: { create: {
      before: options.failSession ? async () => false : policy.beforeSession,
      after: async (session, ctx) => {
        await policy.afterSession!(session, ctx);
        if (options.failAfterSession) throw new Error("Test session failure");
      },
    } } },
    plugins: [{ id: "test-provider", init: () => ({ context: { socialProviders: [{
      id: "keycloak", name: "Test identity boundary", options: { disableSignUp: true }, disableImplicitSignUp: true,
      accountSubject: ({ profile }: { profile: object }) => String((profile as { sub: string }).sub),
      createAuthorizationURL: async ({ state }: { state: string }) => new URL(`https://identity.example/auth?state=${state}`),
      validateAuthorizationCode: async () => ({}), verifyIdToken: async () => true,
      getUserInfo: userInfo, getUserInfoFromIdToken: userInfo,
    }] } }) }],
  });
  const handle = (request: Request) => callback.handle(request, auth.handler);
  async function complete(start: Response, unwrapped = false) {
    const { url } = await start.json();
    const state = new URL(url).searchParams.get("state")!;
    const cookie = start.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
    const request = new Request(`http://localhost:3000/api/auth/callback/keycloak?code=test-code&state=${encodeURIComponent(state)}`, { headers: { cookie } });
    return unwrapped ? auth.handler(request) : handle(request);
  }
  async function signIn(requestSignUp = false, additionalData?: Record<string, unknown>) {
    const start = await auth.api.signInSocial({
      body: { provider: "keycloak", callbackURL: "/staff/rentals", errorCallbackURL: "/sign-in?staffError=1", requestSignUp, additionalData }, asResponse: true,
    });
    return complete(start);
  }
  return { auth, signIn, handle, profile, policy, complete };
}
async function snapshot() {
  return {
    users: (await pool.query("SELECT id, name, email, role, company_id, email_verified FROM app_users ORDER BY id")).rows,
    accounts: (await pool.query("SELECT id, user_id, account_id, issuer, provider_id, ad_object_guid FROM auth_accounts ORDER BY id")).rows,
    sessions: (await pool.query("SELECT id, user_id, staff_issuer, staff_subject, staff_role, staff_ad_object_guid FROM auth_sessions ORDER BY id")).rows,
  };
}
async function assertDenied(f: ReturnType<typeof fixture>, requestSignUp = false) {
  const before = await snapshot();
  const response = await f.signIn(requestSignUp);
  expect(response.headers.get("location")).toContain("staffError=1");
  expect(await snapshot()).toEqual(before);
  return response;
}
async function binding(subject = "new-subject") {
  return (await pool.query(
    `SELECT u.id, u.name, u.email, u.role, u.company_id, u.email_verified, a.id AS account_id, a.issuer
     FROM app_users u JOIN auth_accounts a ON a.user_id = u.id
     WHERE a.provider_id = 'keycloak' AND a.account_id = $1`, [subject],
  )).rows;
}

describe("JIT staff through Better Auth 1.7.30", () => {
  it.each([
    [["GG-Rental-Staff"], "coordinator"], [["GG-Warehouse"], "warehouse"],
    [["Unrelated", "GG-Warehouse", "GG-Rental-Managers"], "warehouse"],
  ])("creates the first %j sign-in as %s with one account and a marked session", async (groups, role) => {
    const response = await fixture({ groups }).signIn();
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toContain("/staff/rentals");
    const rows = await binding();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ role, email: "new.staff@example.test", issuer, company_id: null, email_verified: false });
    const sessions = (await snapshot()).sessions;
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ user_id: rows[0].id, staff_issuer: issuer, staff_subject: "new-subject", staff_role: role });
    expect(await staffSessionAllowed(pool, issuer, rows[0].id, sessions[0].id, role)).toBe(true);
    expect((await pool.query("SELECT access_token, refresh_token, id_token, password FROM auth_accounts WHERE user_id = $1", [rows[0].id])).rows[0]).toEqual({ access_token: null, refresh_token: null, id_token: null, password: null });
  });
  it("reuses a binding across repeat logins and profile/email changes", async () => {
    const f = fixture(); await f.signIn();
    const [first] = await binding();
    f.profile.email = "changed.staff@example.test"; f.profile.name = "Changed Staff";
    await f.signIn();
    expect((await binding())[0]).toMatchObject({ id: first.id, account_id: first.account_id, email: f.profile.email, name: f.profile.name });
    expect(await binding()).toHaveLength(1);
  });
  it("uses email as the display name when UserInfo has no usable name", async () => {
    await fixture({ name: "" }).signIn();
    expect((await binding())[0]).toMatchObject({ name: "new.staff@example.test" });
  });
  it("works as meridian_app with only existing auth-table DML privileges", async () => {
    await pool.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'meridian_app') THEN CREATE ROLE meridian_app NOLOGIN; END IF;
    END $$`);
    await pool.query("GRANT USAGE ON SCHEMA public TO meridian_app");
    await pool.query("GRANT SELECT, INSERT, UPDATE, DELETE ON app_users, auth_accounts, auth_sessions, auth_verifications TO meridian_app");
    const runtime = new Pool({ connectionString: process.env.DATABASE_URL, options: "-c role=meridian_app" });
    try {
      expect((await runtime.query("SELECT current_user AS name")).rows[0].name).toBe("meridian_app");
      const f = fixture({}, runtime);
      expect((await f.signIn()).headers.get("location")).toBe("/staff/rentals");
      f.profile.groups = ["GG-Rental-Staff"];
      expect((await f.signIn()).headers.get("location")).toBe("/staff/rentals");
      expect((await binding())[0].role).toBe("coordinator");
      expect((await snapshot()).sessions).toHaveLength(1);
    } finally { await runtime.end(); }
  });
  it("serializes concurrent first callbacks into one user and one binding", async () => {
    const f = fixture();
    const responses = await Promise.all([f.signIn(), f.signIn()]);
    expect(responses.map((r) => r.headers.get("location"))).toEqual(["/staff/rentals", "/staff/rentals"]);
    expect(await binding()).toHaveLength(1);
    expect((await snapshot()).users).toHaveLength(8);
    expect((await snapshot()).sessions).toHaveLength(2);
  });
  it("rejects a concurrent email collision without leaving an orphan user", async () => {
    const responses = await Promise.all([fixture({ subject: "identity-a" }).signIn(), fixture({ subject: "identity-b" }).signIn()]);
    expect(responses.filter((r) => r.headers.get("location")?.includes("staffError=1"))).toHaveLength(1);
    expect((await snapshot()).users).toHaveLength(8);
    expect((await snapshot()).accounts.filter((a) => a.provider_id === "keycloak")).toHaveLength(3);
    expect((await snapshot()).sessions).toHaveLength(1);
  });
  it("preserves the manual IDs, bindings and rental history", async () => {
    await pool.query("UPDATE rentals SET quoted_by = 'oidc-coordinator', picked_up_by = 'oidc-warehouse' WHERE id = 1042");
    const before = await snapshot();
    for (const i of identities) await fixture({ subject: i.subject, email: i.email, name: i.name,
      groups: [i.role === "coordinator" ? "GG-Rental-Staff" : "GG-Warehouse"] }).signIn();
    const after = await snapshot();
    expect(after.users).toEqual(before.users); expect(after.accounts).toEqual(before.accounts);
    expect((await pool.query("SELECT quoted_by, picked_up_by FROM rentals WHERE id = 1042")).rows[0])
      .toEqual({ quoted_by: "oidc-coordinator", picked_up_by: "oidc-warehouse" });
  });
  it.each(["coordinator", "warehouse"])("changes %s to the other role and revokes prior sessions", async (role) => {
    const f = fixture({ groups: role === "coordinator" ? ["GG-Rental-Staff"] : ["GG-Warehouse"] });
    await f.signIn();
    const [original] = await binding(); const [oldSession] = (await snapshot()).sessions;
    f.profile.groups = role === "coordinator" ? ["GG-Warehouse"] : ["GG-Rental-Staff"];
    expect((await f.signIn()).headers.get("location")).toBe("/staff/rentals");
    const newRole = role === "coordinator" ? "warehouse" : "coordinator";
    expect((await binding())[0]).toMatchObject({ id: original.id, account_id: original.account_id, role: newRole });
    const sessions = (await snapshot()).sessions;
    expect(sessions).toHaveLength(1); expect(sessions[0]).toMatchObject({ staff_role: newRole });
    expect(sessions[0].id).not.toBe(oldSession.id);
    expect(await staffSessionAllowed(pool, issuer, original.id, oldSession.id, newRole)).toBe(false);
  });
  it.each([[], ["GG-Rental-Managers"], ["GG-Rental-Staff", "GG-Warehouse"], ["Unrelated"], [1, "GG-Warehouse"]])(
    "leaves no identity rows or session for groups %j", async (...groups) => { await assertDenied(fixture({ groups })); },
  );
  it("denies after group removal; existing sessions need explicit revocation", async () => {
    const f = fixture(); await f.signIn();
    const [user] = await binding(); const [s] = (await snapshot()).sessions;
    f.profile.groups = []; await assertDenied(f);
    expect(await staffSessionAllowed(pool, issuer, user.id, s.id, user.role)).toBe(true);
    await pool.query("DELETE FROM auth_sessions WHERE user_id = $1", [user.id]);
    expect(await staffSessionAllowed(pool, issuer, user.id, s.id, user.role)).toBe(false);
    await assertDenied(f);
  });
  it.each(["avery@harborline.example", "COORDINATOR@example.test", "dana@meridian.example"])(
    "rejects email collision with %s", async (email) => { await assertDenied(fixture({ email })); },
  );
  it("rejects a profile collision before changing a role or deleting sessions", async () => {
    const f = fixture(); await f.signIn();
    f.profile.groups = ["GG-Rental-Staff"]; f.profile.email = "avery@harborline.example";
    await assertDenied(f);
  });
  it.each([
    { verifiedIssuer: "https://other.example/realms/staff" }, { verifiedSubject: "other-subject" },
    { subject: "" }, { email: "" }, { email: "invalid" },
  ])("rejects invalid claims or profile %j before persistence", async (options) => { await assertDenied(fixture(options)); });
  it("rejects a binding owned by a different issuer", async () => {
    await pool.query("UPDATE auth_accounts SET issuer = 'https://other.example' WHERE user_id = 'oidc-warehouse'");
    await assertDenied(fixture({ subject: "warehouse-subject", email: "warehouse@example.test" }));
  });
  it.each([{ failSession: true }, { failAfterSession: true }])("rolls back on session failure %j", async (options) => {
    expect((await assertDenied(fixture(options))).headers.getSetCookie()).toEqual([]);
  });
  it("rolls back a role transfer and session deletions on failure", async () => {
    await fixture({ groups: ["GG-Rental-Staff"] }).signIn();
    await assertDenied(fixture({ failSession: true }));
  });
  it("does not provision through an account-linking callback", async () => {
    const f = fixture();
    const customer = await f.auth.api.signInEmail({ body: { email: "avery@harborline.example", password: DEMO_PASSWORD }, asResponse: true });
    const cookie = customer.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
    const before = await snapshot();
    const start = await f.auth.api.linkSocialAccount({ headers: new Headers({ cookie }),
      body: { provider: "keycloak", callbackURL: "/staff/rentals", errorCallbackURL: "/sign-in?staffError=1" }, asResponse: true });
    expect((await f.complete(start)).headers.get("location")).toContain("staffError=1");
    expect(await snapshot()).toEqual(before);
  });
  it("requires the transactional handler for a valid code callback", async () => {
    const f = fixture(); const before = await snapshot();
    const start = await f.auth.api.signInSocial({ body: { provider: "keycloak", callbackURL: "/staff/rentals", errorCallbackURL: "/sign-in?staffError=1" }, asResponse: true });
    expect((await f.complete(start, true)).headers.get("location")).toContain("staffError=1");
    expect(await snapshot()).toEqual(before);
  });
  it("does not provision through the ID-token API or without callback scope", async () => {
    const f = fixture(); const before = await snapshot();
    await expect(f.auth.api.signInSocial({ body: { provider: "keycloak", requestSignUp: true,
      idToken: { token: randomUUID() } } })).rejects.toThrow();
    expect(await f.policy.prepareIdentity(f.profile, { issuer, subject: f.profile.sub })).toBe(false);
    expect(await snapshot()).toEqual(before);
  });
  it("keeps public password signup disabled", async () => {
    const f = fixture(); const before = await snapshot();
    await expect(f.auth.api.signUpEmail({ body: { email: "public@example.test", name: "Public", password: randomBytes(24).toString("hex") } })).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
  });
  it("does not create staff accounts or sessions through password sign-in", async () => {
    const f = fixture(); const before = await snapshot();
    await expect(f.auth.api.signInEmail({ body: { email: "dana@meridian.example", password: DEMO_PASSWORD } })).rejects.toThrow();
    expect(await snapshot()).toEqual(before);
  });
  it("keeps JIT independent of client requestSignUp", async () => {
    expect((await fixture().signIn(true)).headers.get("location")).toBe("/staff/rentals");
    await assertDenied(fixture({ subject: "denied", groups: ["GG-Rental-Managers"] }), true);
  });
  it("denies old password, wrong-issuer, wrong-role and eight-hour-old sessions", async () => {
    await fixture().signIn(); const [user] = await binding(); const [s] = (await snapshot()).sessions;
    for (const sql of [
      "UPDATE auth_sessions SET staff_issuer = NULL",
      "UPDATE auth_sessions SET staff_issuer = 'https://other.example'",
      "UPDATE auth_sessions SET staff_issuer = $1, staff_role = 'coordinator'",
      "UPDATE auth_sessions SET staff_issuer = $1, staff_role = 'warehouse', created_at = now() - interval '9 hours'",
    ]) {
      await pool.query(sql, sql.includes("$1") ? [issuer] : []);
      expect(await staffSessionAllowed(pool, issuer, user.id, s.id, user.role)).toBe(false);
    }
  });
});

const warehouseGuid = "00112233-4455-6677-8899-aabbccddeeff";
const coordinatorGuid = "00112233-4455-6677-8899-aabbccddee01";
function directoryFixture() {
  const memberships = new Map([[warehouseGuid, ["GG-Warehouse"]], [coordinatorGuid, ["GG-Rental-Staff"]]]);
  const lookup = vi.fn(async (guid: string) => ({ guid, groups: [...memberships.get(guid)!], enabled: true }));
  const directory = { lookup };
  return { directory, memberships,
    warehouse: fixture({ directory, adGuid: warehouseGuid }),
    coordinator: fixture({ directory, adGuid: coordinatorGuid, subject: "new-coordinator", email: "other.staff@example.test", groups: ["GG-Rental-Staff"] }) };
}
function latch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

describe("scheduled AD session checks", () => {
  it("revokes warehouse after confirmed group loss and preserves identity/history", async () => {
    const s = directoryFixture(); const signedIn = await s.warehouse.signIn();
    const cookie = signedIn.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
    const before = await snapshot();
    const [session] = before.sessions;
    expect((await s.warehouse.auth.api.getSession({ headers: new Headers({ cookie }) }))?.user.id).toBe(session.user_id);
    s.memberships.set(warehouseGuid, []);
    const events: Record<string, unknown>[] = [];
    expect(await checkStaffSessions(pool, s.directory, issuer, (event: Record<string, unknown>) => events.push(event)))
      .toMatchObject({ checked: 1, revoked: 1, failed: 0 });
    const after = await snapshot();
    expect(after.users).toEqual(before.users); expect(after.accounts).toEqual(before.accounts);
    expect(after.sessions).toEqual([]);
    expect(await s.warehouse.auth.api.getSession({ headers: new Headers({ cookie }) })).toBeNull();
    expect(events).toContainEqual(expect.objectContaining({ event: "staff_sessions_revoked", userId: session.user_id,
      reason: "unsupported_or_conflicting_groups", time: expect.any(String) }));
    expect(await staffSessionAllowed(pool, issuer, session.user_id, session.id, "warehouse", true)).toBe(false);
    expect((await pool.query("SELECT count(*)::int AS n FROM rentals WHERE id = 1042")).rows[0].n).toBe(1);
    // Cached Keycloak groups still say Warehouse: they cannot recreate a session.
    await assertDenied(s.warehouse);
    expect(await checkStaffSessions(pool, s.directory, issuer, () => {})).toMatchObject({ checked: 0, revoked: 0, failed: 0 });
  });
  it("retains eligible warehouse/coordinator and customer sessions across repeated runs", async () => {
    const s = directoryFixture(); await s.warehouse.signIn(); await s.coordinator.signIn();
    await s.warehouse.auth.api.signInEmail({ body: { email: "avery@harborline.example", password: DEMO_PASSWORD } });
    const before = await snapshot();
    for (let i = 0; i < 2; i++) expect(await checkStaffSessions(pool, s.directory, issuer, () => {})).toMatchObject({ checked: 2, revoked: 0, failed: 0 });
    expect(await snapshot()).toEqual(before);
  });
  it.each([[], ["GG-Rental-Managers"], ["GG-Warehouse", "GG-Rental-Staff"], ["GG-Rental-Staff"]])(
    "revokes sessions whose role no longer matches %j", async (...groups) => {
      const s = directoryFixture(); await s.warehouse.signIn(); s.memberships.set(warehouseGuid, groups);
      expect(await checkStaffSessions(pool, s.directory, issuer, () => {})).toMatchObject({ revoked: 1, failed: 0 });
    },
  );
  it.each(["directory_bind_failed", "directory_transport_or_lookup_failed", "incomplete_lookup"])(
    "does not revoke on %s, logs safe failure and retries next run", async (reason) => {
      const s = directoryFixture(); await s.warehouse.signIn(); await s.coordinator.signIn();
      const before = await snapshot(); const events: Record<string, unknown>[] = [];
      s.directory.lookup.mockRejectedValue(new DirectoryCheckError(reason));
      expect(await checkStaffSessions(pool, s.directory, issuer, (event: Record<string, unknown>) => events.push(event)))
        .toMatchObject({ checked: 0, revoked: 0, failed: 2 });
      expect(await snapshot()).toEqual(before);
      expect(events.filter((e) => e.event === "staff_check_failed")).toHaveLength(2);
      s.directory.lookup.mockImplementation(async (guid) => ({ guid, groups: [...s.memberships.get(guid)!], enabled: true }));
      expect(await checkStaffSessions(pool, s.directory, issuer, () => {})).toMatchObject({ checked: 2, failed: 0 });
    },
  );
  it("does not treat wrong-GUID evidence as confirmed authorization loss", async () => {
    const s = directoryFixture(); await s.warehouse.signIn(); const before = await snapshot();
    s.directory.lookup.mockResolvedValue({ guid: coordinatorGuid, groups: [], enabled: true });
    expect(await checkStaffSessions(pool, s.directory, issuer, () => {})).toMatchObject({ failed: 1, revoked: 0 });
    expect(await snapshot()).toEqual(before);
  });
  it("revokes a confirmed disabled AD account without deleting its identity", async () => {
    const s = directoryFixture(); await s.warehouse.signIn();
    const before = await snapshot();
    s.directory.lookup.mockResolvedValue({ guid: warehouseGuid, groups: ["GG-Warehouse"], enabled: false });
    const events: Record<string, unknown>[] = [];
    expect(await checkStaffSessions(pool, s.directory, issuer, (e: Record<string, unknown>) => events.push(e))).toMatchObject({ revoked: 1 });
    expect((await snapshot()).accounts).toEqual(before.accounts);
    expect(events).toContainEqual(expect.objectContaining({ reason: "ad_account_disabled" }));
  });
  it("backfills legacy bindings only on verified login, without upgrading legacy sessions", async () => {
    await fixture({ subject: "warehouse-subject", email: "warehouse@example.test" }).signIn();
    const [old] = (await snapshot()).sessions;
    expect(await staffSessionAllowed(pool, issuer, "oidc-warehouse", old.id, "warehouse", true)).toBe(false);
    const s = directoryFixture();
    const events: Record<string, unknown>[] = [];
    expect(await checkStaffSessions(pool, s.directory, issuer, (e: Record<string, unknown>) => events.push(e))).toMatchObject({ failed: 1, revoked: 0 });
    expect(events).toContainEqual(expect.objectContaining({ reason: "missing_object_guid_reauthentication_required" }));
    const before = await binding("warehouse-subject");
    await fixture({ subject: "warehouse-subject", email: "warehouse@example.test", directory: s.directory, adGuid: warehouseGuid }).signIn();
    expect((await binding("warehouse-subject"))[0]).toMatchObject({ id: before[0].id, account_id: before[0].account_id });
    expect(await staffSessionAllowed(pool, issuer, "oidc-warehouse", old.id, "warehouse", true)).toBe(false);
    const fresh = (await snapshot()).sessions.find((v) => v.id !== old.id)!;
    expect(await staffSessionAllowed(pool, issuer, "oidc-warehouse", fresh.id, "warehouse", true)).toBe(true);
  });
  it.each([undefined, "invalid", coordinatorGuid])("requires a valid GUID matching the verified token (%s)", async (verifiedAdGuid) => {
    const s = directoryFixture();
    await assertDenied(fixture({ directory: s.directory, adGuid: verifiedAdGuid ? warehouseGuid : undefined, verifiedAdGuid }));
    expect(s.directory.lookup).not.toHaveBeenCalled();
  });
  it("rejects GUID reassignment or a second subject claiming the same AD identity", async () => {
    const s = directoryFixture(); await s.warehouse.signIn();
    await assertDenied(fixture({ directory: s.directory, adGuid: warehouseGuid, subject: "different-subject", email: "unique@example.test" }));
    await assertDenied(fixture({ directory: s.directory, adGuid: coordinatorGuid }));
  });
  it("revokes then denies a racing login that already fetched stale Keycloak groups", async () => {
    const s = directoryFixture(); const checking = latch(), resume = latch(), providerSeen = latch();
    await s.warehouse.signIn(); s.memberships.set(warehouseGuid, []);
    s.directory.lookup.mockImplementationOnce(async (guid) => {
      checking.release(); await resume.promise; return { guid, groups: [], enabled: true };
    });
    const job = checkStaffSessions(pool, s.directory, issuer, () => {});
    await checking.promise;
    const racing = fixture({ directory: s.directory, adGuid: warehouseGuid, onUserInfo: providerSeen.release }).signIn();
    await providerSeen.promise; resume.release();
    expect(await job).toMatchObject({ revoked: 1 });
    expect((await racing).headers.get("location")).toContain("staffError=1");
    expect((await snapshot()).sessions).toHaveLength(0);
  });
  it("a check waiting behind login revokes the just-issued session using a fresh read", async () => {
    const s = directoryFixture(); const reading = latch(), resume = latch();
    await s.warehouse.signIn();
    s.directory.lookup.mockImplementationOnce(async (guid) => {
      reading.release(); await resume.promise; return { guid, groups: ["GG-Warehouse"], enabled: true };
    });
    const login = s.warehouse.signIn(); await reading.promise;
    s.memberships.set(warehouseGuid, []);
    const job = checkStaffSessions(pool, s.directory, issuer, () => {});
    resume.release(); await login;
    expect(await job).toMatchObject({ revoked: 2 });
    expect((await snapshot()).sessions).toEqual([]);
  });
  it("preserves the new eligible session during a concurrent role transfer", async () => {
    const s = directoryFixture(); await s.warehouse.signIn();
    s.memberships.set(warehouseGuid, ["GG-Rental-Staff"]); s.warehouse.profile.groups = ["GG-Rental-Staff"];
    const [login] = await Promise.all([s.warehouse.signIn(), checkStaffSessions(pool, s.directory, issuer, () => {})]);
    expect(login.headers.get("location")).toBe("/staff/rentals");
    const sessions = (await snapshot()).sessions;
    expect(sessions).toHaveLength(1); expect(sessions[0].staff_role).toBe("coordinator");
  });
  it("prevents overlapping job executions", async () => {
    const s = directoryFixture(); const reading = latch(), resume = latch(); await s.warehouse.signIn();
    s.directory.lookup.mockImplementationOnce(async (guid) => {
      reading.release(); await resume.promise; return { guid, groups: ["GG-Warehouse"], enabled: true };
    });
    const first = checkStaffSessions(pool, s.directory, issuer, () => {}); await reading.promise;
    const events: Record<string, unknown>[] = [];
    expect(await checkStaffSessions(pool, s.directory, issuer, (e: Record<string, unknown>) => events.push(e))).toMatchObject({ checked: 0, revoked: 0 });
    expect(events).toContainEqual(expect.objectContaining({ reason: "already_running" }));
    resume.release(); await first;
  });
  it("runs with column-level read and session-delete grants, without token access", async () => {
    const s = directoryFixture(); await s.warehouse.signIn(); s.memberships.set(warehouseGuid, []);
    await pool.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='meridian_session_checker')
      THEN CREATE ROLE meridian_session_checker NOLOGIN; END IF; END $$`);
    await pool.query(`GRANT USAGE ON SCHEMA public TO meridian_session_checker;
      GRANT SELECT (id,role) ON app_users TO meridian_session_checker;
      GRANT SELECT (user_id,provider_id,issuer,account_id,ad_object_guid) ON auth_accounts TO meridian_session_checker;
      GRANT SELECT (user_id,staff_issuer,staff_subject,staff_role,expires_at,created_at), DELETE ON auth_sessions TO meridian_session_checker;`);
    const runtime = new Pool({ connectionString: process.env.DATABASE_URL, options: "-c role=meridian_session_checker" });
    try {
      await expect(runtime.query("SELECT token FROM auth_sessions")).rejects.toThrow();
      expect(await checkStaffSessions(runtime, s.directory, issuer, () => {})).toMatchObject({ revoked: 1, failed: 0 });
    } finally { await runtime.end(); }
  });
});
