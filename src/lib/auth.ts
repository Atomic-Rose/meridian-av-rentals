import { betterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { genericOAuth, keycloak } from "better-auth/plugins/generic-oauth";
import { pool } from "@/db/pool";
import { keycloakConfig, staffAuthPolicy } from "@/lib/staff-auth";
import { staffCallbackTransaction } from "@/lib/staff-callback";
import { directoryFromEnv } from "../../scripts/lib/staff-directory.mjs";

export const staffOidc = keycloakConfig();
export const staffDirectory = directoryFromEnv();
if (staffDirectory && !staffOidc) throw new Error("Directory authorization requires configured Keycloak staff sign-in.");
const staffCallback = staffCallbackTransaction(pool, process.env.BETTER_AUTH_URL);
const staffPolicy = staffAuthPolicy(pool, staffOidc?.issuer, staffCallback, staffDirectory);

/**
 * Better Auth handles password checks and database-backed sessions.
 * The browser gets an HTTP-only cookie holding a random session token; the session
 * itself lives in auth_sessions, so signing out or expiring it takes effect on the server.
 *
 * Tables come from db/migrations/001_accounts.sql. The `fields` maps translate
 * Better Auth's camelCase names to our snake_case columns.
 */
export const auth = betterAuth({
  database: staffCallback.database,
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL,
  // Provider failures can contain token response details. Surface only our generic UI error.
  logger: { disabled: true },
  // Let our handler sanitize unexpected failures before Better Call can log them.
  onAPIError: { throw: true },
  emailAndPassword: {
    enabled: true,
    disableSignUp: true, // Demo accounts come from the seed script.
  },
  session: {
    modelName: "auth_sessions",
    expiresIn: 60 * 60 * 8, // 8 hours
    additionalFields: {
      staffIssuer: { type: "string", required: false, input: false, fieldName: "staff_issuer" },
      staffSubject: { type: "string", required: false, input: false, fieldName: "staff_subject" },
      staffRole: { type: "string", required: false, input: false, fieldName: "staff_role" },
      staffAdObjectGuid: { type: "string", required: false, input: false, fieldName: "staff_ad_object_guid" },
    },
    fields: {
      userId: "user_id",
      expiresAt: "expires_at",
      ipAddress: "ip_address",
      userAgent: "user_agent",
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
  },
  user: {
    validateUserInfo: staffPolicy.validateUserInfo,
    modelName: "app_users",
    fields: {
      emailVerified: "email_verified",
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
    additionalFields: {
      role: { type: "string", required: true, input: false },
      companyId: { type: "string", required: false, input: false, fieldName: "company_id" },
    },
  },
  account: {
    accountLinking: { enabled: false },
    updateAccountOnSignIn: false,
    modelName: "auth_accounts",
    fields: {
      userId: "user_id",
      accountId: "account_id",
      providerId: "provider_id",
      accessToken: "access_token",
      refreshToken: "refresh_token",
      idToken: "id_token",
      accessTokenExpiresAt: "access_token_expires_at",
      refreshTokenExpiresAt: "refresh_token_expires_at",
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
  },
  databaseHooks: { session: { create: { before: staffPolicy.beforeSession, after: staffPolicy.afterSession } } },
  verification: {
    modelName: "auth_verifications",
    fields: {
      expiresAt: "expires_at",
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
  },
  // Lets server actions set the session cookie after signing in.
  plugins: [
    ...(staffOidc ? [genericOAuth({ config: [{
      ...keycloak({ ...staffOidc, pkce: true, disableSignUp: true, disableImplicitSignUp: true }),
      requireIdTokenVerification: true,
      // Always fetch fresh groups; the default implementation can prefer ID-token claims.
      async getUserInfo(tokens) {
        if (!tokens.accessToken || !tokens.idToken) return null;
        try {
          // Generic OAuth verified this token before calling getUserInfo. Pin the
          // issuer as well, instead of trusting an unexpected discovery issuer.
          const claims = JSON.parse(Buffer.from(tokens.idToken.split(".")[1], "base64url").toString());
          if (claims.iss !== staffOidc.issuer) return null;
          const response = await fetch(`${staffOidc.issuer}/protocol/openid-connect/userinfo`, {
            headers: { Authorization: `Bearer ${tokens.accessToken}` },
            cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10000),
          });
          if (!response.ok) return null;
          const profile = await response.json();
          // The provider verifies ID-token signature, audience, issuer and nonce,
          // then checks that UserInfo.sub equals its verified ID-token subject.
          if (!await staffPolicy.prepareIdentity(profile, { issuer: claims.iss, subject: claims.sub, adObjectGuid: claims.ad_object_guid })) return null;
          return profile;
        } catch { return null; }
      },
    }] })] : []),
    nextCookies(),
  ],
});

// The callback transaction commits only after Better Auth issues its marked
// session successfully. Other endpoints use the original shared pool normally.
export const handleAuth = (request: Request) => staffCallback.handle(request, auth.handler);
