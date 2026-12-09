import { betterAuth } from "better-auth";
import { nextCookies } from "better-auth/next-js";
import { pool } from "@/db/pool";

/**
 * Better Auth handles password checks and database-backed sessions.
 * The browser gets an HTTP-only cookie holding a random session token; the session
 * itself lives in auth_sessions, so signing out or expiring it takes effect on the server.
 *
 * Tables come from db/migrations/001_accounts.sql. The `fields` maps translate
 * Better Auth's camelCase names to our snake_case columns.
 */
export const auth = betterAuth({
  database: pool,
  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL,
  emailAndPassword: {
    enabled: true,
    disableSignUp: true, // Demo accounts come from the seed script.
  },
  session: {
    modelName: "auth_sessions",
    expiresIn: 60 * 60 * 8, // 8 hours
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
  verification: {
    modelName: "auth_verifications",
    fields: {
      expiresAt: "expires_at",
      createdAt: "created_at",
      updatedAt: "updated_at",
    },
  },
  // Lets server actions set the session cookie after signing in.
  plugins: [nextCookies()],
});
