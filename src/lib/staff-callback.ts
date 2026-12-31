import { AsyncLocalStorage } from "node:async_hooks";
import type { Pool, PoolClient } from "pg";
import type { Db } from "@/db/pool";
import { isAPIError } from "better-auth/api";

export type StaffIdentity = { userId: string; issuer: string; subject: string; role: string; adGuid?: string };
type CallbackScope = {
  client?: PoolClient;
  identity?: StaffIdentity;
  sessionId?: string;
};

/**
 * One transaction for JIT provisioning and Better Auth's session INSERT. Start it
 * only after provider verification, so consuming OAuth state is never rolled back.
 * Better Auth 1.7.30's returning-account path does not start a nested transaction.
 */
export function staffCallbackTransaction(pool: Pool, publicURL?: string) {
  const storage = new AsyncLocalStorage<CallbackScope>();
  const currentDb = (): Db => storage.getStore()?.client ?? pool;
  // Kysely's Postgres driver uses connect/query/release. Route only this auth
  // instance's callback queries through its leased client; never mutate the pool.
  const database = {
    async connect() {
      const client = storage.getStore()?.client;
      if (!client) return pool.connect();
      return { query: client.query.bind(client), release() { /* outer handler owns it */ } };
    },
    end: () => pool.end(),
  };

  async function begin() {
    const scope = storage.getStore();
    if (!scope) throw new Error("Staff provisioning requires the code callback.");
    if (!scope.client) {
      scope.client = await pool.connect();
      await scope.client.query("BEGIN");
      // Shared with the existing manual provisioner. Serialize identity/email
      // resolution through session issuance, including concurrent first logins.
      await scope.client.query("SELECT pg_advisory_xact_lock(1042)");
    }
    return scope;
  }

  async function handle(request: Request, handler: (request: Request) => Promise<Response>) {
    const url = new URL(request.url);
    const failureURL = new URL("/sign-in?staffError=1", publicURL ?? url.origin);
    if (request.method !== "GET" || url.pathname !== "/api/auth/callback/keycloak") {
      try { return await handler(request); }
      catch (error) {
        return Response.json({ error: "authentication_failed" }, { status: isAPIError(error) ? error.statusCode : 500 });
      }
    }
    return storage.run({}, async () => {
      const scope = storage.getStore()!;
      try {
        const response = await handler(request);
        if (scope.client) {
          const identity = scope.identity;
          const { rowCount } = identity && scope.sessionId ? await scope.client.query(
            `SELECT 1 FROM auth_sessions WHERE id = $1 AND user_id = $2
             AND staff_issuer = $3 AND staff_subject = $4 AND staff_role = $5 AND expires_at > now()
             AND staff_ad_object_guid IS NOT DISTINCT FROM $6::uuid`,
            [scope.sessionId, identity.userId, identity.issuer, identity.subject, identity.role, identity.adGuid ?? null],
          ) : { rowCount: 0 };
          if (response.status !== 302 || !response.headers.has("location") || rowCount !== 1) {
            await scope.client.query("ROLLBACK");
            // Never send cookies or error details from an aborted callback.
            return Response.redirect(failureURL, 302);
          }
          await scope.client.query("COMMIT");
        }
        return response;
      } catch {
        await scope.client?.query("ROLLBACK").catch(() => {});
        // Do not expose SQL, connection strings or provider response details.
        return Response.redirect(failureURL, 302);
      } finally { scope.client?.release(); }
    });
  }

  return { database, currentDb, current: () => storage.getStore(), begin, handle };
}

export type StaffCallbackTransaction = ReturnType<typeof staffCallbackTransaction>;
