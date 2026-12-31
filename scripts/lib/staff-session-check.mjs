import { staffRole } from "./staff-roles.mjs";
import { DirectoryCheckError, normalizeGuid } from "./staff-directory.mjs";

/** @param {import('pg').Pool} pool */
export async function checkStaffSessions(pool, directory, issuer, log = (event) => console.log(JSON.stringify(event))) {
  const client = await pool.connect();
  const emit = (event) => log({ time: new Date().toISOString(), ...event });
  let locked = false;
  let checked = 0, revoked = 0, failed = 0;
  try {
    locked = (await client.query("SELECT pg_try_advisory_lock(1043) AS locked")).rows[0].locked;
    if (!locked) { emit({ event: "staff_check_skipped", reason: "already_running" }); return { checked, revoked, failed }; }
    const { rows: candidates } = await client.query(
      `SELECT DISTINCT a.user_id FROM auth_accounts a JOIN app_users u ON u.id = a.user_id
       JOIN auth_sessions s ON s.user_id = a.user_id AND s.staff_issuer = a.issuer AND s.staff_subject = a.account_id
       WHERE a.provider_id = 'keycloak' AND a.issuer = $1 AND u.role IN ('coordinator','warehouse')
         AND s.staff_role IN ('coordinator','warehouse') AND s.expires_at > now()
         AND s.created_at > now() - interval '8 hours' ORDER BY a.user_id`, [issuer],
    );
    for (const { user_id: userId } of candidates) {
      try {
        await client.query("BEGIN");
        // The JIT callback holds this same transaction lock before its fresh
        // LDAPS read through session commit: no stale evidence after revocation.
        await client.query("SELECT pg_advisory_xact_lock(1042)");
        const { rows } = await client.query(
          `SELECT a.account_id, a.ad_object_guid::text FROM auth_accounts a JOIN app_users u ON u.id = a.user_id
           WHERE a.user_id = $1 AND a.provider_id = 'keycloak' AND a.issuer = $2
             AND u.role IN ('coordinator','warehouse') AND EXISTS (
               SELECT 1 FROM auth_sessions s WHERE s.user_id = a.user_id AND s.staff_issuer = a.issuer
               AND s.staff_subject = a.account_id AND s.staff_role IN ('coordinator','warehouse')
               AND s.expires_at > now() AND s.created_at > now() - interval '8 hours')`, [userId, issuer],
        );
        if (!rows.length) { await client.query("COMMIT"); continue; }
        const guid = rows.length === 1 && normalizeGuid(rows[0].ad_object_guid);
        if (!guid) throw new DirectoryCheckError("missing_object_guid_reauthentication_required");
        const evidence = await directory.lookup(guid);
        if (evidence.guid !== guid || !Array.isArray(evidence.groups) ||
            !evidence.groups.every((g) => typeof g === "string") || typeof evidence.enabled !== "boolean") throw new DirectoryCheckError("incomplete_lookup");
        const role = evidence.enabled ? staffRole(evidence.groups) : null;
        const result = await client.query(
          `DELETE FROM auth_sessions WHERE user_id = $1 AND staff_issuer = $2 AND staff_subject = $3
           AND staff_role IN ('coordinator','warehouse') AND staff_role IS DISTINCT FROM $4
           AND expires_at > now()`, [userId, issuer, rows[0].account_id, role],
        );
        await client.query("COMMIT");
        checked++;
        if (result.rowCount) {
          revoked += result.rowCount;
          emit({ event: "staff_sessions_revoked", userId, sessions: result.rowCount,
            reason: !evidence.enabled ? "ad_account_disabled" : !role ? "unsupported_or_conflicting_groups" : "ad_role_changed" });
        }
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        failed++;
        emit({ event: "staff_check_failed", userId,
          reason: error instanceof DirectoryCheckError ? error.code : "database_or_check_failed" });
      }
    }
    emit({ event: "staff_check_complete", checked, revoked, failed });
    return { checked, revoked, failed };
  } finally {
    if (locked) await client.query("SELECT pg_advisory_unlock(1043)").catch(() => {});
    client.release();
  }
}
