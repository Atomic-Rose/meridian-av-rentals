# JIT staff sign-in: implementation and APP01 handoff

> For the subsequent directory-backed session-revocation rollout, use
> [the revocation runbook](staff-session-revocation.md). It supersedes the
> group-removal timing and deployment instructions here, and uses APP01's current
> `app.keycloak.env` file. Legacy JIT behavior below describes commit `c20d3ea`.

This branch starts from the clean deployed Keycloak commit `4fe69a0`. Nothing has been pushed, merged or deployed. Use the existing origin `https://rentals.meridianstarlabs.com`, staff entry `/staff/rentals`, issuer `https://id.meridianstarlabs.com/realms/rentals-staff`, confidential client `meridian-staff`, and callback `/api/auth/callback/keycloak`.

## Provisioning and session policy

Create staff in AD, directly under `OU=Staff,OU=Rentals,...` for the configured One Level search, and add exactly one supported group. Meridian no longer requires `scripts/provision-staff.mjs` for new users. Keycloak's existing AD-password/OTP browser flow remains responsible for MFA; this change does not edit it.

| Fresh Keycloak UserInfo groups | Result |
| --- | --- |
| `GG-Rental-Staff` only, plus any unrelated groups | Coordinator |
| `GG-Warehouse` only, plus any unrelated groups | Warehouse |
| Both supported groups | Denied |
| Neither, including Managers-only | Denied |

An eligible first callback creates one `app_users` row and one `auth_accounts` row with provider `keycloak`, the configured issuer, and immutable `sub`. A returning binding retains both its local user ID and account ID, including the two manually provisioned demo users and all rental references. Names and emails can change as profile data; emails are normalized to lowercase. A collision with any other local user, including a customer, seeded staff user, or another Keycloak identity, denies the callback without linking, merging, updating the collided account or revoking its sessions. `email_verified: false` is accepted; it does not select or link an identity.

Exactly one supported group is required on **every new sign-in**. A supported role transfer updates the same user and deletes **all** of that user's prior Meridian sessions in the same transaction. Group loss or conflicting groups deny the new login without deleting the existing identity/history.

**Timing:** AD changes must first reach the DC used by Keycloak and then become visible through its LDAP/group mapper and user cache. Depending on mapper mode, this may require LDAP synchronization and clearing the realm user cache. Do not assume a fixed delay or that “sync changed users” alone refreshes group membership. Check the actual federated groups in Keycloak after replication. Import Users allows Keycloak to import a federated user at first lookup/login; manual Keycloak user creation is unnecessary. See [Keycloak LDAP import and caching](https://www.keycloak.org/docs/latest/server_admin/).

Meridian fetches UserInfo on each new code callback; it does not poll AD during an existing session. A group removal does **not** immediately revoke Meridian sessions. Existing grants remain usable up to eight hours from original session creation unless explicitly revoked, or until a later successful role-transfer login revokes them. Revoke immediately with the command below after making the change visible to Keycloak. In-flight actions may finish; the next page/action must fail. Keycloak logout alone does not delete Meridian database sessions.

## Why this hook and transaction order

The lockfile and installed package both specify **Better Auth 1.7.30**. The installed Generic OAuth implementation, `oauth2/callback`, `oauth2/link-account`, OAuth request state, session hooks, and Kysely PostgreSQL connection lifecycle were inspected before implementation. [Better Auth's OAuth documentation](https://better-auth.com/docs/concepts/oauth) describes the validation hook; the installed code determines the exact order here:

1. Better Auth validates/consumes OAuth state, exchanges the authorization code with PKCE, and verifies the ID-token signature, issuer/audience and nonce through discovery/JWKS.
2. The custom provider callback pins the verified token issuer to configuration, fetches fresh HTTPS UserInfo, and explicitly compares its `sub` with the verified ID-token `sub` **before writes**. Parsed OAuth state must describe sign-in, not account linking. Only the wrapped GET Keycloak callback has the server-owned provisioning scope.
3. After issuer/subject, email and group validation, a PostgreSQL transaction takes advisory lock `1042` (shared with the legacy manual provisioner), resolves the issuer/subject binding, checks email ownership and creates/updates staff rows. The lock serializes concurrent first logins and email collisions through session issuance. All other app requests retain their normal pooled connections.
4. Better Auth finds the now-bound account using its existing provider/subject mechanism. `validateUserInfo` requires this request's prepared identity and checks the current role/binding; the original one-use session proof is then consumed by `session.create.before`. `session.create.after` records the issued session ID.
5. The HTTP wrapper commits only after the successful redirect and the matching marked session exist. Failed callbacks roll back users, bindings, profile/role changes, session deletions and new sessions, and emit no session cookies. OAuth state consumption happened before this transaction and is not resurrected by a rollback.

The auth instance's PostgreSQL connection facade routes only active callback queries onto the leased transaction client. Better Auth 1.7.30's returning-account path does not start a nested transaction. Regression tests exercise its real callback/session pipeline, concurrent requests, and failure after session insertion; recheck this contract before any future auth-library upgrade.

Both password signup and Generic OAuth signup remain disabled. `requestSignUp: true` does not grant any eligibility. There is no JIT through customer/password flows, account-link callbacks, an unwrapped callback, or client-submitted ID tokens. Token persistence and account cookies remain disabled. The outer handler sanitizes unexpected failures before the HTTP library can log provider/SQL details. No tokens, passwords or client secrets are needed to provision identities or inspect counts.

The existing session gate on staff pages/server actions and workflow role checks remain intact. Old staff password sessions remain denied. **No new migration is needed**: migration 005 already supplies the session proof columns, issuer column, and unique Keycloak-subject/user indexes. One realm is configured for provider `keycloak`; an existing same-subject binding with a different issuer is rejected rather than adopted. No customer or rental migration, reset or seed is required.

## APP01: preflight, images and database roles

Run the following manually as `administrator` in a Bash login shell on APP01, from the reviewed checkout. Keep secrets in the existing private env file; do not use shell tracing, print `app.env`, dump `podman inspect` without a field selector, or put connection strings/passwords in command arguments. The existing `BETTER_AUTH_SECRET`, Keycloak secret and runtime settings are retained.

```bash
set -euo pipefail
umask 077
ENV_FILE="$HOME/.config/meridian-rentals/app.env"
CA_FILE="$HOME/.config/meridian-rentals/keycloak-root.crt"
APP_IMAGE=localhost/meridian-rentals:staff-jit
TOOLS_IMAGE=localhost/meridian-rentals-tools:staff-jit
BACKUP="$HOME/.config/meridian-rentals/jit-backup-$(date +%Y%m%d%H%M%S)"
test -r "$ENV_FILE"
test -r "$CA_FILE"
mkdir -p "$BACKUP"
cp -p "$ENV_FILE" "$BACKUP/app.env"
chmod 600 "$ENV_FILE" "$BACKUP/app.env"
podman inspect --format '{{.Image}}' meridian-rentals-app > "$BACKUP/old-image"
podman image tag "$(cat "$BACKUP/old-image")" localhost/meridian-rentals:pre-jit
podman inspect --format '{{index .Config.Labels "PODMAN_SYSTEMD_UNIT"}}' meridian-rentals-app
systemctl --user list-unit-files --type=service --no-pager
loginctl show-user administrator -p Linger
podman build --target runner -t "$APP_IMAGE" .
podman build --target tools -t "$TOOLS_IMAGE" .
chmod 644 "$CA_FILE"
```

Use the existing boot owner: Quadlet, a regular user systemd service, or the user `podman-restart.service`. Do not create a second launcher. Save the `BACKUP` path privately for rollback. Use your normal PostgreSQL backup/snapshot procedure before replacement; this rollout changes no schema but successful staff sign-ins can update roles/profile data.

Preflight below must succeed **as `meridian_app`**, using `app.env`. It checks migration 005's columns/indexes, required existing DML privileges, runtime CA path, localhost binding and trusted Node discovery without printing credentials. It does not require runtime access to the migrator's `schema_migrations` table. `NODE_EXTRA_CA_CERTS` must already be in `app.env` so Node reads it **at process startup**. The public CA is mounted read-only with a shared SELinux label because tools and app both use it. Keep TLS verification enabled.

```bash
podman run --rm --network host --env-file "$ENV_FILE" \
  -v "$CA_FILE:/etc/meridian/keycloak-root.crt:ro,z" \
  "$TOOLS_IMAGE" node --input-type=module -e '
    import pg from "pg";
    if (process.env.HOSTNAME !== "127.0.0.1" || process.env.PORT !== "3000" ||
        process.env.BETTER_AUTH_URL !== "https://rentals.meridianstarlabs.com" ||
        process.env.KEYCLOAK_ISSUER !== "https://id.meridianstarlabs.com/realms/rentals-staff" ||
        process.env.KEYCLOAK_CLIENT_ID !== "meridian-staff" || !process.env.KEYCLOAK_CLIENT_SECRET ||
        process.env.NODE_EXTRA_CA_CERTS !== "/etc/meridian/keycloak-root.crt" ||
        process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") process.exit(1);
    const c = new pg.Client({connectionString:process.env.DATABASE_URL});
    try {
      await c.connect();
      if ((await c.query("SELECT current_user AS name")).rows[0].name !== "meridian_app") process.exitCode=1;
      if ((await c.query(`SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema()
        AND ((table_name=$1 AND column_name=ANY($2::text[])) OR (table_name=$3 AND column_name=$4))`,
        ["auth_sessions",["staff_issuer","staff_subject","staff_role"],"auth_accounts","issuer"])).rowCount !== 4) process.exitCode=1;
      if ((await c.query("SELECT 1 FROM pg_indexes WHERE schemaname=current_schema() AND indexname=ANY($1::text[])",
        [["auth_accounts_keycloak_subject_idx","auth_accounts_keycloak_user_idx"]])).rowCount !== 2) process.exitCode=1;
      for (const [table, privileges] of Object.entries({
        app_users:["SELECT","INSERT","UPDATE"], auth_accounts:["SELECT","INSERT","UPDATE"],
        auth_sessions:["SELECT","INSERT","UPDATE","DELETE"],
        auth_verifications:["SELECT","INSERT","UPDATE","DELETE"]
      })) for (const privilege of privileges) {
        if (!(await c.query("SELECT has_table_privilege(current_user,$1,$2) AS ok",[table,privilege])).rows[0].ok) process.exitCode=1;
      }
      const r=await fetch(process.env.KEYCLOAK_ISSUER+"/.well-known/openid-configuration");
      if (!r.ok || (await r.json()).issuer !== process.env.KEYCLOAK_ISSUER) process.exitCode=1;
      if (!process.exitCode) console.log("meridian_app, migration 005, DML permissions and trusted discovery OK");
    } catch { console.error("Preflight failed; check private configuration, database grants and TLS trust."); process.exitCode=1; }
    finally { await c.end(); }'
```

There is **no migration command for this JIT change**. If an environment is unexpectedly missing migration 005, stop this rollout and apply pending migrations using a separately configured, mode-600 `migrator.env` with `DATABASE_URL` for **`meridian_migrator`**. Never run migrations as `meridian_app`, and never install the migrator connection string in the app container. For that recovery case only:

```bash
MIGRATOR_ENV="$HOME/.config/meridian-rentals/migrator.env"
test -r "$MIGRATOR_ENV"
chmod 600 "$MIGRATOR_ENV"
podman run --rm --network host --env-file "$MIGRATOR_ENV" \
  -v "$CA_FILE:/etc/meridian/keycloak-root.crt:ro,z" "$TOOLS_IMAGE" \
  node --input-type=module -e '
    import pg from "pg";
    import {migrate} from "./scripts/migrate.mjs";
    const c=new pg.Client({connectionString:process.env.DATABASE_URL});
    try {
      await c.connect();
      if ((await c.query("SELECT current_user AS name")).rows[0].name !== "meridian_migrator") process.exitCode=1;
      else await migrate();
    } catch { console.error("Migration failed; review privately."); process.exitCode=1; }
    finally { await c.end(); }'
```

Repeat runtime preflight after any recovery. Do not run `db:reset`, `db:seed`, `db:setup` or the legacy staff provisioner on APP01 for this rollout.

## Replace the container: choose the existing boot branch

### A. Existing rootless Quadlet

This changes only the image in the existing source; its CA mount, env file, host network, restart policy and boot target stay in effect. The checks assume the source uses the settings from the deployed Keycloak rollout.

```bash
read -r -p 'Existing app user service (including .service): ' APP_UNIT
QUADLET="$(systemctl --user show "$APP_UNIT" -p SourcePath --value)"
test -f "$QUADLET"
test "${QUADLET##*.}" = container
grep -Eq '^ContainerName=meridian-rentals-app[[:space:]]*$' "$QUADLET"
grep -Eq '^Network=host[[:space:]]*$' "$QUADLET"
grep -Fq '/etc/meridian/keycloak-root.crt:ro' "$QUADLET"
cp -p "$QUADLET" "$BACKUP/app.container"
printf '%s\n' "$QUADLET" > "$BACKUP/quadlet-path"
printf '%s\n' "$APP_UNIT" > "$BACKUP/app-unit"
export QUADLET APP_IMAGE
python3 - <<'PY'
import os,pathlib,re
p=pathlib.Path(os.environ['QUADLET'])
text,n=re.subn(r'^Image=.*$', 'Image='+os.environ['APP_IMAGE'], p.read_text(), flags=re.M)
if n!=1: raise SystemExit('Expected one image declaration; reconcile the existing Quadlet first')
p.write_text(text)
PY
systemctl --user daemon-reload
systemctl --user restart "$APP_UNIT"
systemctl --user is-active "$APP_UNIT"
# For the existing WantedBy=default.target; check the actual target if different.
test -L "$XDG_RUNTIME_DIR/systemd/generator/default.target.wants/$APP_UNIT"
```

### B. Existing regular user systemd service

Keep its enabled boot unit. The new drop-in starts the replacement by name and overrides any older generated `--new` lifecycle commands. If a `95-staff-jit.conf` already exists, review it rather than overwriting it.

```bash
read -r -p 'Existing app user service (including .service): ' APP_UNIT
case "$(systemctl --user show "$APP_UNIT" -p SourcePath --value)" in
  *.container) echo 'Use branch A for Quadlet'; exit 1 ;;
esac
systemctl --user is-enabled "$APP_UNIT"
DROPIN="$HOME/.config/systemd/user/$APP_UNIT.d/95-staff-jit.conf"
test ! -e "$DROPIN"
printf '%s\n' "$APP_UNIT" > "$BACKUP/app-unit"
printf '%s\n' "$DROPIN" > "$BACKUP/dropin-path"
systemctl --user stop "$APP_UNIT"
if podman container exists meridian-rentals-app; then
  podman rename meridian-rentals-app meridian-rentals-app-pre-jit
fi
podman create --name meridian-rentals-app --network host --env-file "$ENV_FILE" \
  -v "$CA_FILE:/etc/meridian/keycloak-root.crt:ro,z" "$APP_IMAGE"
mkdir -p "$(dirname "$DROPIN")"
cat > "$DROPIN" <<'UNIT'
[Service]
Type=simple
PIDFile=
ExecStartPre=
ExecStart=
ExecStart=/usr/bin/podman start --attach meridian-rentals-app
ExecStop=
ExecStop=/usr/bin/podman stop --ignore --time 20 meridian-rentals-app
ExecStopPost=
Restart=always
UNIT
systemctl --user daemon-reload
systemctl --user start "$APP_UNIT"
systemctl --user is-active "$APP_UNIT"
systemctl --user is-enabled "$APP_UNIT"
```

### C. Existing rootless podman-restart.service

Use only when there is no competing app-specific service or Quadlet.

```bash
systemctl --user is-enabled podman-restart.service
podman stop meridian-rentals-app
podman rename meridian-rentals-app meridian-rentals-app-pre-jit
podman run -d --name meridian-rentals-app --network host --restart=always \
  --env-file "$ENV_FILE" -v "$CA_FILE:/etc/meridian/keycloak-root.crt:ro,z" "$APP_IMAGE"
```

If none of these describes the actual launcher, reconcile it before replacement. Rootless restart policies need their existing boot service; Quadlets use `[Install]` targets rather than `systemctl enable` on the generated service. See [Podman restart behavior](https://docs.podman.io/en/latest/markdown/podman-run.1.html) and [Quadlet](https://docs.podman.io/en/stable/markdown/podman-systemd.unit.5.html).

## Health, revocation, reboot and rollback

```bash
podman ps --filter name=meridian-rentals-app --format '{{.Names}} {{.Status}}'
podman exec meridian-rentals-app node --input-type=module -e '
  if (process.env.HOSTNAME!=="127.0.0.1" || process.env.NODE_EXTRA_CA_CERTS!=="/etc/meridian/keycloak-root.crt") process.exit(1);
  const r=await fetch(process.env.KEYCLOAK_ISSUER+"/.well-known/openid-configuration");
  if (!r.ok || (await r.json()).issuer!==process.env.KEYCLOAK_ISSUER) process.exit(1);
  console.log("Runtime trust and issuer OK");'
curl --fail --silent --show-error http://127.0.0.1:3000/sign-in -o /dev/null
curl --fail --silent --show-error https://rentals.meridianstarlabs.com/sign-in -o /dev/null
ss -ltn '( sport = :3000 )'
loginctl show-user administrator -p Linger
```

Expect sign-in HTTP 200, no rental data when visiting `/staff/rentals` anonymously, listener `127.0.0.1:3000`, and `Linger=yes`. Use the already trusted Caddy CA with curl if necessary, never `-k`. After live acceptance, reboot at your chosen maintenance time (`sudo systemctl reboot`), reconnect and repeat health checks; verify the same app service is active (A/B) or `podman-restart.service` remains enabled (C). No new boot service is installed by this feature.

For immediate session revocation, obtain the local user ID from the metadata query in the live test below and run:

```bash
read -r -p 'Local Meridian user ID to revoke: ' STAFF_USER_ID
podman run --rm --network host --env-file "$ENV_FILE" \
  -v "$CA_FILE:/etc/meridian/keycloak-root.crt:ro,z" "$TOOLS_IMAGE" \
  node scripts/revoke-staff-sessions.mjs "$STAFF_USER_ID"
```

To roll back, set `BACKUP` to the saved directory and `ENV_FILE` to the existing app.env path. For A, restore `app.container` to the saved `quadlet-path`, daemon-reload and restart the saved `app-unit`. For B/C, stop the current launcher/container, replace the container using the saved image, and restore the same launcher:

```bash
read -r -p 'Saved jit-backup directory (absolute path): ' BACKUP
ENV_FILE="$HOME/.config/meridian-rentals/app.env"
CA_FILE="$HOME/.config/meridian-rentals/keycloak-root.crt"
# A only:
QUADLET="$(cat "$BACKUP/quadlet-path")"
APP_UNIT="$(cat "$BACKUP/app-unit")"
cp -p "$BACKUP/app.container" "$QUADLET"
systemctl --user daemon-reload
systemctl --user restart "$APP_UNIT"
```

For B only:

```bash
APP_UNIT="$(cat "$BACKUP/app-unit")"
systemctl --user stop "$APP_UNIT"
podman rm -f meridian-rentals-app
if podman container exists meridian-rentals-app-pre-jit; then
  podman rename meridian-rentals-app-pre-jit meridian-rentals-app
else
  podman create --name meridian-rentals-app --network host --env-file "$ENV_FILE" \
    -v "$CA_FILE:/etc/meridian/keycloak-root.crt:ro,z" "$(cat "$BACKUP/old-image")"
fi
rm -- "$(cat "$BACKUP/dropin-path")"
systemctl --user daemon-reload
systemctl --user start "$APP_UNIT"
```

For C only:

```bash
podman stop meridian-rentals-app
podman rm meridian-rentals-app
podman rename meridian-rentals-app-pre-jit meridian-rentals-app
podman start meridian-rentals-app
```

Repeat health/boot checks. There is no down migration or database restore: preserve all new rentals and identity rows. Rolling back to `4fe69a0` stops JIT and restores its role-mismatch denial, but existing JIT-created bindings use the same schema and remain usable when their supported group agrees with the stored role. Do not rerun the old manual provisioner to change a user's role.

## Windows: a new AD warehouse user, without manual provisioning

On a Windows machine with the ActiveDirectory module and authorized AD account-creation rights, create the user **directly** in the searched OU. Choose a unique AD-managed email. Password entry stays secure and is not echoed or stored in the script. These commands use the existing domain and OUs; they do not create new infrastructure. See [New-ADUser](https://learn.microsoft.com/powershell/module/activedirectory/new-aduser) and [Add-ADGroupMember](https://learn.microsoft.com/powershell/module/activedirectory/add-adgroupmember).

```powershell
Import-Module ActiveDirectory
$domain = Get-ADDomain
$staffOu = "OU=Staff,OU=Rentals,$($domain.DistinguishedName)"
Get-ADOrganizationalUnit -Identity $staffOu | Out-Null
$sam = 'demo.warehouse.jit'
$email = Read-Host 'Unique AD-managed email for demo.warehouse.jit'
if (Get-ADUser -Filter { SamAccountName -eq $sam }) { throw 'Use a new account name; do not overwrite an existing user.' }
if (Get-ADUser -Filter { mail -eq $email }) { throw 'Email already exists in AD.' }
$password = Read-Host 'New AD password' -AsSecureString
New-ADUser -Name $sam -SamAccountName $sam -DisplayName 'Demo Warehouse JIT' `
  -UserPrincipalName "$sam@$($domain.DNSRoot)" -EmailAddress $email `
  -Path $staffOu -AccountPassword $password -Enabled $true -ChangePasswordAtLogon $false
Remove-Variable password
Add-ADGroupMember -Identity 'GG-Warehouse' -Members $sam
Get-ADUser -Identity $sam -Properties mail | Select-Object SamAccountName, DistinguishedName, mail
Get-ADPrincipalGroupMembership -Identity $sam | Select-Object Name
```

Confirm the DN is immediately under the Staff OU, the email is unique in Meridian too, and there is no direct or nested membership that produces `GG-Rental-Staff` in UserInfo. Allow AD replication to the DC Keycloak uses. **Do not run the Meridian provisioner, manually add a Keycloak user, or import a hand-created Keycloak identity.** Keycloak must discover/import this AD user during login. If OTP is not yet enrolled, complete the existing browser flow's OTP enrollment; do not relax the MFA flow for the test.

1. Open Edge/Chrome **InPrivate**, visit `https://rentals.meridianstarlabs.com/staff/rentals`, choose **Sign in with staff account**, and sign in as `demo.warehouse.jit` using its AD password and OTP. Expect the warehouse workspace. Verify pickup and return are available on suitable accepted rentals and issuing a quote is denied, including direct server-action submission with that browser's session.
2. Run the APP01 metadata query below. Expect one user, one binding and role `warehouse`. Record the returned local user ID, subject and account ID privately; no tokens are selected. Sign out of Meridian and Keycloak (or use a clean InPrivate window), complete a second password/OTP sign-in, rerun the query and expect the **same** user/account IDs and counts of one. The session count may differ; it is not the identity count.

```bash
read -r -p 'AD email used for the new JIT account: ' JIT_EMAIL
printf '%s' "$JIT_EMAIL" | podman run --rm -i --network host --env-file "$ENV_FILE" \
  -v "$CA_FILE:/etc/meridian/keycloak-root.crt:ro,z" "$TOOLS_IMAGE" \
  node --input-type=module -e '
    import pg from "pg";
    let email=""; for await (const part of process.stdin) email+=part;
    const c=new pg.Client({connectionString:process.env.DATABASE_URL});
    try {
      await c.connect();
      const {rows}=await c.query(`SELECT u.id AS user_id, u.role, a.id AS account_id, a.issuer, a.account_id AS subject,
        (SELECT count(*)::int FROM app_users WHERE lower(email)=$1) AS email_users,
        (SELECT count(*)::int FROM auth_accounts WHERE user_id=u.id AND provider_id=$2) AS user_bindings,
        (SELECT count(*)::int FROM auth_accounts WHERE issuer=a.issuer AND account_id=a.account_id AND provider_id=$2) AS identity_bindings,
        (SELECT count(*)::int FROM auth_sessions WHERE user_id=u.id AND expires_at>now()) AS active_sessions
        FROM app_users u JOIN auth_accounts a ON a.user_id=u.id
        WHERE lower(u.email)=$1 AND a.provider_id=$2`,[email.trim().toLowerCase(),"keycloak"]);
      console.log(JSON.stringify(rows,null,2));
      if (rows.length!==1 || rows[0].email_users!==1 ||
          rows[0].user_bindings!==1 || rows[0].identity_bindings!==1) process.exitCode=1;
    } catch { console.error("Metadata verification failed."); process.exitCode=1; }
    finally { await c.end(); }'
```

3. Remove the approved AD group from Windows, allow replication, synchronize the relevant Keycloak LDAP/group mapper if required by its configured mode, and clear its user cache if necessary. Confirm Keycloak now reports neither supported group for the imported user. No manual Keycloak account creation is needed for this check.

```powershell
Remove-ADGroupMember -Identity 'GG-Warehouse' -Members 'demo.warehouse.jit' -Confirm:$false
Get-ADPrincipalGroupMembership -Identity 'demo.warehouse.jit' | Select-Object Name
```

4. Keep one Meridian session open. Group removal alone may leave it valid; run the immediate Meridian revocation command above with the recorded local user ID. Reload both staff routes and submit a previously valid staff action from that browser: both must deny access and make no rental change. In a clean InPrivate window, a new AD-password/OTP sign-in must fail staff access. Rerun the metadata query: expect the same one user/binding and `active_sessions: 0`. If it succeeds, first investigate Keycloak's cached group membership; do not claim AD removal has propagated without checking it.
5. Repeat negative checks with Managers-only and both supported groups; verify no new user/binding/session. For a supported warehouse→coordinator transfer, remove Warehouse, add Rental-Staff, refresh the LDAP/cache view, and sign in again. Expect the same user/account IDs, coordinator permissions and denial of all prior warehouse sessions. Restore the intended lab group after testing.

Keep browser action requests, cookies, authorization codes and OTP enrollment material on the test machine; do not export them into logs/issues. Hidden UI controls are not sufficient evidence of server authorization. Customer and seeded staff password-session denials remain covered by regression tests and should be smoke tested after replacement.

## Verification status

- `npm test`: **80 tests passed** across five files on a fresh isolated PostgreSQL 18 cluster at `127.0.0.1:55433`. It was stopped afterward. The restricted `meridian_app` test uses only schema usage and existing auth-table DML grants, not schema-owner privileges. Existing local databases were not reset.
- `npm run typecheck`, `npm run lint`, and `npm run build`: passed. No dependency or lockfile changes.
- `npx vitest run --config vitest.auth.config.mts`: the 33 policy/request-boundary/rules tests can also run without PostgreSQL. Full tests additionally cover JIT, manual-binding/history preservation, concurrent first callbacks/email collisions, role transfers, rollback after session insertion, and the rental workflow.
- Bash command blocks were syntax checked. VM image builds and deployment commands were not executed here.

The callback tests substitute the external provider response and exercise actual Better Auth/SQL/session behavior; trusted live Keycloak discovery/JWKS, nonce/PKCE enforcement, AD import/group-cache behavior, OTP, rootless container startup and reboot remain lab acceptance checks. No VM commands in this document have been executed by Codex.
