import type { BetterAuthOptions } from "better-auth";
import { getOAuthState } from "better-auth/api";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Db } from "@/db/pool";
import type { StaffCallbackTransaction } from "@/lib/staff-callback";
import { staffRole } from "../../scripts/lib/staff-roles.mjs";
import { normalizeGuid } from "../../scripts/lib/staff-directory.mjs";

export { staffRole };
export type StaffDirectory = { lookup(guid: string): Promise<{ guid: string | null; groups: string[]; enabled: boolean }> };

export function keycloakConfig(env: Record<string, string | undefined> = process.env) {
  const values = [env.KEYCLOAK_ISSUER, env.KEYCLOAK_CLIENT_ID, env.KEYCLOAK_CLIENT_SECRET];
  if (values.every((value) => !value)) return null;
  if (values.some((value) => !value)) throw new Error("Set all three KEYCLOAK environment variables.");
  const issuer = env.KEYCLOAK_ISSUER!.replace(/\/$/, "");
  const url = new URL(issuer);
  if (url.protocol !== "https:" || url.search || url.hash || url.username || url.password) {
    throw new Error("KEYCLOAK_ISSUER must be an HTTPS realm URL.");
  }
  return { issuer, clientId: env.KEYCLOAK_CLIENT_ID!, clientSecret: env.KEYCLOAK_CLIENT_SECRET! };
}

// Better Auth 1.7.30 passes the same endpoint context to validation and DB hooks.
// The proof is request-local, never inferred from an existing account or cookie.
export function staffAuthPolicy(db: Db, issuer: string | undefined, callback?: StaffCallbackTransaction, directory?: StaffDirectory | null) {
  const proofs = new WeakMap<object, { userId: string; subject: string; role: string; adGuid?: string }>();
  const currentDb = () => callback?.currentDb() ?? db;

  // Called only from the provider's verified getUserInfo path. Repeat the
  // issuer/subject comparison before doing any writes (Generic OAuth also checks
  // the subject afterward). State and the outer scope exclude links/ID-token APIs.
  async function prepareIdentity(profile: Record<string, unknown>, verified: { issuer: unknown; subject: unknown; adObjectGuid?: unknown }) {
    if (!issuer || !callback?.current()) return false;
    const state = await getOAuthState();
    const role = staffRole(profile.groups);
    const parsed = z.object({
      sub: z.string().min(1),
      email: z.string().trim().toLowerCase().email(),
      name: z.string().trim().nullish(),
    }).safeParse(profile);
    if (!state || state.link || !state.codeVerifier ||
        verified.issuer !== issuer || !parsed.success || parsed.data.sub !== verified.subject || !role) return false;
    const adGuid = directory ? normalizeGuid(profile.ad_object_guid) : undefined;
    if (directory && (!adGuid || adGuid !== normalizeGuid(verified.adObjectGuid))) return false;

    const scope = await callback.begin();
    const tx = scope.client!;
    const { sub, email } = parsed.data;
    const name = parsed.data.name || email;
    const { rows: bindings } = await tx.query(
      `SELECT a.user_id, a.issuer, a.ad_object_guid::text, u.role, u.company_id FROM auth_accounts a
       JOIN app_users u ON u.id = a.user_id
       WHERE a.provider_id = 'keycloak' AND a.account_id = $1 FOR UPDATE OF a, u`, [sub],
    );
    const binding = bindings[0];
    if (bindings.length > 1 || (binding && (binding.issuer !== issuer || binding.company_id !== null ||
        !["coordinator", "warehouse"].includes(binding.role)))) return false;
    if (directory) {
      if (binding?.ad_object_guid && binding.ad_object_guid !== adGuid) return false;
      // This read happens under the same lock as scheduled revocation, after
      // waiting for it. Neither cached Keycloak claims nor an old AD read suffice.
      const evidence = await directory.lookup(adGuid!);
      if (evidence.guid !== adGuid || !evidence.enabled || staffRole(evidence.groups) !== role) return false;
      const { rowCount } = await tx.query(
        `SELECT 1 FROM auth_accounts WHERE provider_id = 'keycloak' AND issuer = $1
         AND ad_object_guid = $2 AND user_id <> $3`, [issuer, adGuid, binding?.user_id ?? ""],
      );
      if (rowCount) return false;
    }
    // Email is mutable profile data, never the lookup key for an identity.
    const { rowCount: collisions } = await tx.query(
      "SELECT 1 FROM app_users WHERE lower(email) = $1 AND id <> $2", [email, binding?.user_id ?? ""],
    );
    if (collisions) return false;

    const userId = binding?.user_id ?? `staff_${randomUUID()}`;
    if (!binding) {
      await tx.query(
        `INSERT INTO app_users (id, name, email, email_verified, role, company_id)
         VALUES ($1, $2, $3, $4, $5, NULL)`, [userId, name, email, profile.email_verified === true, role],
      );
      await tx.query(
        `INSERT INTO auth_accounts (id, user_id, account_id, provider_id, issuer, ad_object_guid)
         VALUES ($1, $2, $3, 'keycloak', $4, $5)`, [randomUUID(), userId, sub, issuer, adGuid ?? null],
      );
    } else {
      if (binding.role !== role) await tx.query("DELETE FROM auth_sessions WHERE user_id = $1", [userId]);
      await tx.query(
        `UPDATE app_users SET name = $2, email = $3, email_verified = $4, role = $5, updated_at = now()
         WHERE id = $1`, [userId, name, email, profile.email_verified === true, role],
      );
      if (adGuid) await tx.query("UPDATE auth_accounts SET ad_object_guid = $2 WHERE user_id = $1 AND provider_id = 'keycloak'", [userId, adGuid]);
    }
    scope.identity = { userId, issuer, subject: sub, role, adGuid: adGuid ?? undefined };
    return true;
  }

  const validateUserInfo: NonNullable<NonNullable<BetterAuthOptions["user"]>["validateUserInfo"]> = async ({ user, source }, ctx) => {
    if (source.oauth?.providerId !== "keycloak") return;
    const profile = source.oauth.profile;
    const role = staffRole(profile?.groups);
    const identity = callback?.current()?.identity;
    if (!issuer || source.action !== "sign-in" || ctx.path !== "/callback/:id" || ctx.params?.id !== "keycloak" ||
        typeof profile?.sub !== "string" || !profile.sub || !role || !identity ||
        identity.userId !== user.id || identity.subject !== profile.sub || identity.role !== role || identity.issuer !== issuer) return { error: "staff_access_denied" };
    const { rows } = await currentDb().query(
      `SELECT u.id, u.role FROM auth_accounts a JOIN app_users u ON u.id = a.user_id
       WHERE a.provider_id = 'keycloak' AND a.account_id = $1 AND a.issuer = $2`,
      [profile.sub, issuer],
    );
    if (rows.length !== 1 || rows[0].id !== user.id || rows[0].role !== role) return { error: "staff_access_denied" };
    proofs.set(ctx.context, { userId: rows[0].id, subject: profile.sub, role, adGuid: identity.adGuid });
  };
  const beforeSession: NonNullable<NonNullable<NonNullable<BetterAuthOptions["databaseHooks"]>["session"]>["create"]>["before"] = async (session, ctx) => {
    const proof = ctx && proofs.get(ctx.context);
    if (ctx) proofs.delete(ctx.context);
    const { rows } = await currentDb().query("SELECT role FROM app_users WHERE id = $1", [session.userId]);
    if (!rows.length) return false;
    if (issuer && rows[0].role !== "customer" && (!proof || proof.userId !== session.userId || proof.role !== rows[0].role)) return false;
    return { data: {
      ...session,
      staffIssuer: proof ? issuer : null,
      staffSubject: proof?.subject ?? null,
      staffRole: proof?.role ?? null,
      staffAdObjectGuid: proof?.adGuid ?? null,
      // Staff group grants last at most eight hours, regardless of rolling refresh.
      ...(proof ? { expiresAt: new Date(Date.now() + 8 * 60 * 60 * 1000) } : {}),
    } };
  };
  const afterSession: NonNullable<NonNullable<NonNullable<BetterAuthOptions["databaseHooks"]>["session"]>["create"]>["after"] = async (session) => {
    const scope = callback?.current();
    if (scope?.identity?.userId === session.userId) scope.sessionId = session.id;
  };
  return { prepareIdentity, validateUserInfo, beforeSession, afterSession };
}

export async function staffSessionAllowed(db: Db, issuer: string | undefined, userId: string, sessionId: string, role: string, directoryRequired = false) {
  if (role === "customer" || !issuer) return true;
  const { rowCount } = await db.query(
    `SELECT 1 FROM auth_sessions s JOIN auth_accounts a
       ON a.user_id = s.user_id AND a.provider_id = 'keycloak'
      AND a.issuer = s.staff_issuer AND a.account_id = s.staff_subject
     WHERE s.id = $1 AND s.user_id = $2 AND s.staff_issuer = $3 AND s.staff_role = $4
       AND s.expires_at > now() AND s.created_at > now() - interval '8 hours'
       ${directoryRequired ? "AND s.staff_ad_object_guid IS NOT NULL AND s.staff_ad_object_guid = a.ad_object_guid" : ""}`,
    [sessionId, userId, issuer, role],
  );
  return rowCount === 1;
}
