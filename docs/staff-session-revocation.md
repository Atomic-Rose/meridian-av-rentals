# Scheduled AD staff-session revocation

The initial implementation was based on JIT commit `c20d3ea`; see [the clean-release reconciliation](staff-session-release.md) for the verified APP01 packaging and runtime settings. The operator subsequently reported successful live scheduled revocation. No live AD or deployment actions were performed by Codex. Keep the existing public hostname, Keycloak client/MFA flow and staff route. The working APP01 web env file is **`~/.config/meridian-rentals/app.directory.env`**, a complete web env file; the checker uses its separate `staff-session-check.env`.

## Behavior and trust boundary

The one-shot job runs on each minute boundary (60 seconds, scheduler accuracy 1 second) under the rootless administrator user manager. It examines only staff identities with active Keycloak-backed Meridian sessions. It looks up each person by **binary AD objectGUID**, never email, name, username or a guessed relationship to Keycloak `sub`.

| Successful current AD evidence | Sessions affected |
| --- | --- |
| Exactly `GG-Warehouse` | Revoke applicable coordinator sessions; keep warehouse sessions |
| Exactly `GG-Rental-Staff` | Revoke applicable warehouse sessions; keep coordinator sessions |
| Both, neither, or Managers-only | Revoke applicable staff sessions |
| AD account disabled | Revoke applicable staff sessions |
| LDAP/TLS/bind/timeout/referral/incomplete lookup failure | Log failure; do not revoke; retry next run |

“Applicable” means the same local user, Keycloak issuer/subject and a staff session role. Customer sessions, accounts, identity bindings, rentals and rental audit/history are preserved. Confirmed deletion is logged **after commit**, with UTC time, local user ID, count and a fixed reason. Raw LDAP/SQL errors, credentials, tokens and connection strings are not logged. A second job run after revocation has nothing more to delete. A PostgreSQL session advisory lock prevents overlapping jobs even when launched outside systemd.

The directory group query uses AD's recursive `member:1.2.840.113556.1.4.1941:` matching rule, including direct and nested membership. Both configured group DNs are verified as readable groups with the expected sAMAccountName and stable objectGUID before interpreting a complete membership result. Referrals, partial/ranged results, multiple/missing users, missing required attributes and user moves/renames/deletions during the lookup are failed checks. An unresolved GUID is not treated as confirmed removal.

**Align Keycloak before enabling:** its AD group mapper must be READ_ONLY and use `LOAD_GROUPS_BY_MEMBER_ATTRIBUTE_RECURSIVELY`, with the supported groups in its group search scope. Its client Group Membership mapper must emit the same flat group names. Verify direct and nested examples in your installed Keycloak version; no Keycloak/AD configuration is changed by this repository. AD primary-group membership is not represented by this LDAP member-chain rule: never use a supported role group as the user's primary group. Distribution/intermediate groups must be inside the agreed directory read/search scope. See [Microsoft's matching-rule semantics](https://learn.microsoft.com/en-us/windows/win32/adsi/search-filter-syntax) and [Keycloak LDAP administration](https://www.keycloak.org/docs/latest/server_admin/).

The read-only service account must have reliable list/read access to the Staff OU, group search base, both supported group objects and every nested link needed for the membership query. Required attributes include objectGUID, distinguishedName, userAccountControl, objectClass, sAMAccountName and member/memberOf links. A narrowly delegated **Read all properties** grant over those objects is suitable; no directory write or privileged group membership is needed. AD can silently hide information under restrictive ACLs, so positive-control warehouse/coordinator and nested-group checks with this exact bind account are required rollout prerequisites. A zero-row group result is meaningful only under that verified read contract. Do not change those ACLs without revalidating it.

### Preventing stale claims from restoring access

When `STAFF_DIRECTORY_CHECK_ENABLED=true`, **every new staff login** requires both eligible fresh Keycloak UserInfo groups and a fresh LDAPS role result that agrees with them. The LDAPS read occurs inside the same advisory-locked transaction (`1042`) used by JIT provisioning and the job. A login waiting behind revocation reads AD afterward; a check waiting behind login re-reads and can delete the just-issued session. Role-transfer logins and checks are serialized too.

An LDAP outage denies new staff logins but does not broadly revoke existing sessions. Once access is restored in AD, login still needs a fresh successful LDAPS read, current agreeing Keycloak groups and the unchanged AD-password/OTP flow. It never restores access solely from cached Keycloak claims or a previous successful directory check. AD replication and Keycloak group-cache refresh still matter for restoring a role; stale claims that disagree with AD deny login.

Revocation invalidates the next server request, not an action already executing or data already displayed. Refreshing an open staff tab must lose access. Existing sessions remain subject to the original eight-hour cap and server-side workflow role checks.

## Immutable GUID and safe existing-user rollout

The installed Better Auth version remains **1.7.30**, verified against the lockfile and callback code. Its existing ID-token verification, issuer/audience, state, nonce, PKCE and UserInfo-subject checks are preserved. The new GUID claim must match in **both the verified ID token and fresh UserInfo** before any binding is written.

On RENTALS-ID01, review/configure a client protocol mapper for `meridian-staff`:

| Mapper setting | Value |
| --- | --- |
| Type | User Attribute (`oidc-usermodel-attribute-mapper`) |
| User attribute | `LDAP_ID` (Keycloak's federation-owned metadata) |
| Token claim | `ad_object_guid` |
| JSON type / multivalued | String / OFF |
| Add to ID token / UserInfo | ON / ON |

The LDAP provider's UUID LDAP attribute must be **objectGUID**. `LDAP_ID` must contain its canonical textual UUID, not the Keycloak user ID, username, email, raw binary or base64. Do not create an ordinary user-editable “AD GUID” attribute. Ensure users cannot edit LDAP_ID through Account APIs/profile settings and that it is not replaced by a hardcoded mapper. Keycloak treats such federation identifiers as read-only metadata; verify this on the installed version and compare each demo user's LDAP_ID with `Get-ADUser ... -Properties ObjectGUID` before activation. References: [Keycloak federation metadata](https://github.com/keycloak/keycloak/blob/main/federation/ldap/src/main/java/org/keycloak/storage/ldap/LDAPStorageProvider.java) and [read-only user metadata guidance](https://www.keycloak.org/docs/latest/server_admin/#_user-profile).

Migration **006_staff_directory.sql** adds nullable GUID columns to the existing binding and session tables, plus one unique issuer/GUID binding index. It does not backfill by email, rewrite local IDs or delete anything. Once directory enforcement is enabled:

1. Legacy sessions without their own GUID proof are denied staff access, even after their account is later backfilled. Staff must sign in again through AD password/OTP.
2. A fresh verified callback with matching token/UserInfo GUID and successful LDAPS authorization backfills the **existing** issuer/subject binding, preserving user/account IDs and history. New identities receive the GUID during JIT creation.
3. A different GUID on an already bound identity, or a second Keycloak subject claiming the same issuer/GUID, is denied. Do not auto-link recreated Keycloak accounts; review those cases explicitly.
4. The job logs `missing_object_guid_reauthentication_required` for an active legacy binding and leaves its rows alone. Such sessions already fail the enforced web gate. Have staff reauthenticate; do not infer GUIDs or manually update them from email.

Configure and verify the mapper first, apply migration 006, then replace the web container with enforcement enabled, have the two existing staff reauthenticate, and enable the timer after the positive-control check. Before the flag is enabled the original JIT behavior remains available for staging. Do not leave a revoker running against a web process that still allows stale-claim-only logins.

## APP01 preparation and images

Run as `administrator` in Bash, from the reviewed checkout. Do not enable shell tracing. Use rootless Podman; do not use `sudo podman`.

```bash
set -euo pipefail
umask 077
CONFIG="$HOME/.config/meridian-rentals"
WEB_ENV="$CONFIG/app.directory.env"
JOB_ENV="$CONFIG/staff-session-check.env"
KEYCLOAK_CA="$CONFIG/keycloak-root.crt"
LDAPS_CA="$CONFIG/ldaps-root.crt"
APP_IMAGE=localhost/meridian-rentals:staff-revocation
TOOLS_IMAGE=localhost/meridian-rentals-tools:staff-revocation
BACKUP="$CONFIG/revocation-backup-$(date +%Y%m%d%H%M%S)"
test -r "$WEB_ENV"
test -r "$KEYCLOAK_CA"
mkdir -p "$BACKUP"
cp -p "$WEB_ENV" "$BACKUP/app.directory.env"
chmod 600 "$WEB_ENV" "$BACKUP/app.directory.env"
podman inspect --format '{{.Image}}' meridian-rentals-app > "$BACKUP/old-image"
podman image tag "$(cat "$BACKUP/old-image")" localhost/meridian-rentals:pre-revocation
podman inspect --format '{{index .Config.Labels "PODMAN_SYSTEMD_UNIT"}}' meridian-rentals-app
systemctl --user list-unit-files --type=service --no-pager
podman build --target runner -t "$APP_IMAGE" .
podman build --target tools -t "$TOOLS_IMAGE" .
```

The only new runtime package is pinned `ldapts@9.3.11` (Node >=22); existing dependencies were not upgraded. The tools image already copies `scripts/`, including the new shared directory client and one-shot script.

Obtain the public LDAPS issuing CA chain from your CA administrator. It is **different from Keycloak's HTTPS CA**. Copy only public PEM certificates, never private keys, to APP01:

```bash
read -r -p 'Path to the trusted public LDAPS CA PEM: ' CA_SOURCE
install -m 644 "$CA_SOURCE" "$LDAPS_CA"
getent hosts rentals-dc01.ad.meridianstarlabs.com
openssl s_client -connect rentals-dc01.ad.meridianstarlabs.com:636 \
  -servername rentals-dc01.ad.meridianstarlabs.com \
  -verify_hostname rentals-dc01.ad.meridianstarlabs.com \
  -CAfile "$LDAPS_CA" -verify_return_error -brief < /dev/null
```

Required network access: APP01 `10.130.0.35` → RENTALS-DC01 TCP **636**, DNS resolution of that exact certificate hostname, existing APP01→DB01 PostgreSQL access, and existing web→Keycloak HTTPS. Allow the new database principal in DB01's existing pg_hba/firewall policy for APP01 only; keep the current database TLS policy and credentials protected. No DC inbound access from the browser and no LDAP 389/plaintext fallback are needed. The code uses a dedicated explicit TLS `ca`, hostname verification, TLS >=1.2 and 5-second operation/connect timeouts. `NODE_EXTRA_CA_CERTS` remains the Keycloak HTTPS trust input; it does not replace `STAFF_LDAP_CA_FILE`.

## Private LDAP and database job configuration

Have the AD administrator supply a dedicated read-only bind account with the read contract above. Do not reuse a staff password or put the account in a supported staff group. The following stores its password as a rootless Podman secret without echoing it, placing it in shell history/arguments, or writing it into either env file:

```bash
python3 -c 'import getpass,sys; sys.stdout.write(getpass.getpass("Read-only LDAP service-account password: "))' \
  | podman secret create meridian-staff-ldap -
```

Do not overwrite an existing secret implicitly. For a later rotation use a new secret name and recreate both containers/services with it, then remove the retired secret after review. Both the web process and job read `/run/secrets/staff-ldap-password`, mounted with container UID/GID 1000 and mode 0400. The web runner's `node` user has UID 1000; the job also runs as 1000. This avoids exposing the LDAP password in container environment or making a host credential file world-readable.

On **DB01**, as the PostgreSQL administrator, connect to the existing application database, create a dedicated login principal and set its password through psql's hidden prompt. These are instructions only; no database/AD principal was created here. Use the database name from the working application configuration; this is not a new database:

```bash
read -r -p 'Existing Meridian application database name: ' APP_DB_NAME
sudo -u postgres psql -X -v ON_ERROR_STOP=1 -d "$APP_DB_NAME"
```

At the psql prompt:

```text
SELECT 'CREATE ROLE meridian_session_checker LOGIN' WHERE NOT EXISTS
  (SELECT 1 FROM pg_roles WHERE rolname = 'meridian_session_checker') \gexec
\password meridian_session_checker
SELECT format('GRANT CONNECT ON DATABASE %I TO meridian_session_checker', current_database()) \gexec
\q
```

Back on APP01, create private env files without printing their contents. This reuses the existing web database endpoint/database/TLS query settings while setting **only the job** to the new database role. Enter the actual DNs (the group OUs need not match the examples in `.env.example`). This preserves the web `DATABASE_URL` and its `meridian_app` credential, `BETTER_AUTH_SECRET`, Keycloak secret, hostname and CA setting.

```bash
export WEB_ENV JOB_ENV
python3 - <<'PY'
import getpass,os,pathlib,tempfile,urllib.parse
web=pathlib.Path(os.environ['WEB_ENV'])
lines=web.read_text().splitlines()
existing=dict(s.split('=',1) for s in lines if s and not s.startswith('#') and '=' in s)
u=urllib.parse.urlsplit(existing['DATABASE_URL'])
if urllib.parse.unquote(u.username or '')!='meridian_app': raise SystemExit('Web runtime must use meridian_app')
values={
 'STAFF_DIRECTORY_CHECK_ENABLED':'true',
 'STAFF_LDAPS_URL':'ldaps://rentals-dc01.ad.meridianstarlabs.com:636',
 'STAFF_LDAP_BASE_DN':input('Groups OU search base DN: '),
 'STAFF_LDAP_USERS_DN':input('Exact Staff OU DN (one-level user search): '),
 'STAFF_LDAP_COORDINATOR_DN':input('GG-Rental-Staff distinguishedName: '),
 'STAFF_LDAP_WAREHOUSE_DN':input('GG-Warehouse distinguishedName: '),
 'STAFF_LDAP_BIND_DN':input('Read-only LDAP service account DN: '),
 'STAFF_LDAP_PASSWORD_FILE':'/run/secrets/staff-ldap-password',
 'STAFF_LDAP_CA_FILE':'/etc/meridian/ldaps-root.crt',
}
if any(not v or any(c in v for c in '\r\n\0') for v in values.values()): raise SystemExit('Invalid setting')
password=getpass.getpass('meridian_session_checker database password: ')
if not password: raise SystemExit('Empty database password')
host=u.hostname
if not host: raise SystemExit('Missing database hostname')
if ':' in host: host='['+host+']'
authority='meridian_session_checker:'+urllib.parse.quote(password,safe='')+'@'+host+((':'+str(u.port)) if u.port else '')
job={**values,'KEYCLOAK_ISSUER':existing['KEYCLOAK_ISSUER'],
 'DATABASE_URL':urllib.parse.urlunsplit((u.scheme,authority,u.path,u.query,u.fragment))}
for key in ('PGSSLMODE','PGSSLROOTCERT'):
    if key in existing: job[key]=existing[key]
def save(p,text):
    fd,name=tempfile.mkstemp(dir=p.parent)
    with os.fdopen(fd,'w') as f: f.write(text)
    os.replace(name,p); os.chmod(p,0o600)
save(pathlib.Path(os.environ['JOB_ENV']), '\n'.join(k+'='+v for k,v in job.items())+'\n')
save(web, '\n'.join([s for s in lines if s.split('=',1)[0] not in values]+[k+'='+v for k,v in values.items()])+'\n')
PY
```

If DB01 uses a separate certificate file, preserve its existing verified trust configuration and mount that file into the job as well; do not disable PostgreSQL TLS to make the new role connect. The stock unit includes the new LDAPS trust mount only, since DB TLS files depend on the existing installation. Never copy the app's Keycloak or Better Auth secrets into `JOB_ENV`.

## Migration and least-privilege grants

Use the separate mode-600 `~/.config/meridian-rentals/migrator.env`, whose database credential is **meridian_migrator**. Do not run this using the web env or checker credential. Take your normal database backup first. This command validates the migration identity without printing the connection string and sanitizes failures:

```bash
MIGRATOR_ENV="$CONFIG/migrator.env"
test -r "$MIGRATOR_ENV"
chmod 600 "$MIGRATOR_ENV"
podman run --rm --network host --env-file "$MIGRATOR_ENV" \
  -v "$KEYCLOAK_CA:/etc/meridian/keycloak-root.crt:ro,z" "$TOOLS_IMAGE" \
  node --input-type=module -e '
    import pg from "pg"; import {migrate} from "./scripts/migrate.mjs";
    const c=new pg.Client({connectionString:process.env.DATABASE_URL});
    try { await c.connect();
      if ((await c.query("SELECT current_user AS name")).rows[0].name!=="meridian_migrator") throw Error();
      await migrate();
    } catch { console.error("Migration failed; review private configuration/database state."); process.exitCode=1; }
    finally { await c.end(); }'
```

Grant the checker only schema usage, the named non-secret read columns, and session deletion. It has no token/password-column access, no app-user/account/rental updates, no DDL and no need for Keycloak API credentials. The app's existing table DML grants normally cover new columns automatically; the explicit column grants below also support deployments with column-level grants. Run as **meridian_migrator** (the existing table owner):

```bash
cat <<'SQL' | podman run --rm -i --network host --env-file "$MIGRATOR_ENV" \
  -v "$KEYCLOAK_CA:/etc/meridian/keycloak-root.crt:ro,z" "$TOOLS_IMAGE" \
  node --input-type=module -e '
    import pg from "pg"; let sql=""; for await(const part of process.stdin) sql+=part;
    const c=new pg.Client({connectionString:process.env.DATABASE_URL});
    try { await c.connect();
      if ((await c.query("SELECT current_user AS name")).rows[0].name!=="meridian_migrator") throw Error();
      await c.query(sql);
      console.log("Directory-check grants applied");
    } catch { console.error("Grant failed; review table ownership/private configuration."); process.exitCode=1; }
    finally { await c.end(); }'
GRANT USAGE ON SCHEMA public TO meridian_session_checker;
GRANT SELECT (id, role) ON app_users TO meridian_session_checker;
GRANT SELECT (user_id, provider_id, issuer, account_id, ad_object_guid) ON auth_accounts TO meridian_session_checker;
GRANT SELECT (user_id, staff_issuer, staff_subject, staff_role, expires_at, created_at), DELETE ON auth_sessions TO meridian_session_checker;
GRANT SELECT (ad_object_guid), INSERT (ad_object_guid), UPDATE (ad_object_guid) ON auth_accounts TO meridian_app;
GRANT SELECT (staff_ad_object_guid), INSERT (staff_ad_object_guid), UPDATE (staff_ad_object_guid) ON auth_sessions TO meridian_app;
SQL
```

PostgreSQL's advisory lock functions are normally executable by PUBLIC. If that default was hardened away, have the DBA grant the checker EXECUTE on `pg_catalog.pg_try_advisory_lock(bigint)`, `pg_catalog.pg_advisory_unlock(bigint)`, and `pg_catalog.pg_advisory_xact_lock(bigint)`. The app already uses the last function. Restrict the checker's pg_hba entry to APP01 and the application database; use the existing authenticated/TLS policy, not trust authentication.

## Replace the web container while preserving its boot owner

The web **must** be updated too, since stale-claim re-login prevention and GUID session proof are part of this change. Keep host networking and `127.0.0.1:3000`. Preserve the existing Keycloak CA mount and `NODE_EXTRA_CA_CERTS`. Add the distinct LDAPS CA mount and read-only Podman secret. Choose the branch matching the existing boot setup discovered earlier.

### Existing Quadlet

```bash
read -r -p 'Existing app user service (.service): ' APP_UNIT
QUADLET="$(systemctl --user show "$APP_UNIT" -p SourcePath --value)"
test -f "$QUADLET"
test "${QUADLET##*.}" = container
cp -p "$QUADLET" "$BACKUP/app.container"
printf '%s\n' "$QUADLET" > "$BACKUP/quadlet-path"
printf '%s\n' "$APP_UNIT" > "$BACKUP/app-unit"
export QUADLET APP_IMAGE WEB_ENV LDAPS_CA
python3 - <<'PY'
import os,pathlib
p=pathlib.Path(os.environ['QUADLET']); text=p.read_text()
if 'ContainerName=meridian-rentals-app' not in text or 'Network=host' not in text: raise SystemExit('Reconcile existing Quadlet first')
out=[]; section=''
for line in text.splitlines():
    if line.startswith('['):
        section=line.strip(); out.append(line)
        if section=='[Container]': out += ['Image='+os.environ['APP_IMAGE'], 'EnvironmentFile='+os.environ['WEB_ENV'],
          'Volume='+os.environ['LDAPS_CA']+':/etc/meridian/ldaps-root.crt:ro,z',
          'Secret=meridian-staff-ldap,target=staff-ldap-password,uid=1000,gid=1000,mode=0400']
        continue
    if section=='[Container]' and (line.startswith(('Image=','EnvironmentFile=')) or
       (line.startswith('Volume=') and '/etc/meridian/ldaps-root.crt' in line) or
       line.startswith('Secret=meridian-staff-ldap,')): continue
    out.append(line)
p.write_text('\n'.join(out)+'\n')
PY
systemctl --user daemon-reload
systemctl --user restart "$APP_UNIT"
systemctl --user is-active "$APP_UNIT"
```

### Existing regular user service that starts the named container

This is the start-by-name service used in the JIT rollout. The preflight reads ExecStart privately and refuses a service that recreates the old image. If it fails, reconcile that launcher's definition before continuing; do not create a competing service.

```bash
read -r -p 'Existing app user service (.service): ' APP_UNIT
export APP_UNIT
python3 - <<'PY'
import os,subprocess
s=subprocess.check_output(['systemctl','--user','show',os.environ['APP_UNIT'],'-p','ExecStart','--value'],text=True)
if ' start ' not in s or 'meridian-rentals-app' not in s: raise SystemExit('Service must start the existing named container')
PY
systemctl --user is-enabled "$APP_UNIT"
printf '%s\n' "$APP_UNIT" > "$BACKUP/app-unit"
systemctl --user stop "$APP_UNIT"
if podman container exists meridian-rentals-app; then podman rename meridian-rentals-app meridian-rentals-app-pre-directory; fi
podman create --name meridian-rentals-app --network host --env-file "$WEB_ENV" \
  -v "$KEYCLOAK_CA:/etc/meridian/keycloak-root.crt:ro,z" \
  -v "$LDAPS_CA:/etc/meridian/ldaps-root.crt:ro,z" \
  --secret meridian-staff-ldap,target=staff-ldap-password,uid=1000,gid=1000,mode=0400 "$APP_IMAGE"
systemctl --user start "$APP_UNIT"
systemctl --user is-active "$APP_UNIT"
```

### Existing rootless podman-restart.service (no app-specific unit)

```bash
systemctl --user is-enabled podman-restart.service
podman stop meridian-rentals-app
podman rename meridian-rentals-app meridian-rentals-app-pre-directory
podman run -d --name meridian-rentals-app --network host --restart=always --env-file "$WEB_ENV" \
  -v "$KEYCLOAK_CA:/etc/meridian/keycloak-root.crt:ro,z" \
  -v "$LDAPS_CA:/etc/meridian/ldaps-root.crt:ro,z" \
  --secret meridian-staff-ldap,target=staff-ldap-password,uid=1000,gid=1000,mode=0400 "$APP_IMAGE"
```

## Job installation, health and boot checks

Have the existing coordinator and warehouse reauthenticate through AD password/OTP, confirming the mapper and GUID backfill. The job's initial health check must retain their eligible sessions (`checked: 2`, `revoked: 0`, `failed: 0` if exactly those two are active). Test nested membership separately on approved lab accounts. A `checked: 0` result does not verify directory credentials or authorization correctness.

```bash
podman exec meridian-rentals-app node --input-type=module -e '
  import {access} from "node:fs/promises";
  if(process.env.STAFF_DIRECTORY_CHECK_ENABLED!=="true" || process.env.HOSTNAME!=="127.0.0.1") process.exit(1);
  await access(process.env.STAFF_LDAP_CA_FILE); await access(process.env.STAFF_LDAP_PASSWORD_FILE);
  const r=await fetch(process.env.KEYCLOAK_ISSUER+"/.well-known/openid-configuration");
  if(!r.ok) process.exit(1); console.log("Directory enforcement, secret/CA readability and Keycloak HTTPS OK");'
curl --fail --silent --show-error https://rentals.meridianstarlabs.com/sign-in -o /dev/null
ss -ltn '( sport = :3000 )'
install -D -m 644 deploy/systemd/user/meridian-staff-session-check.service "$HOME/.config/systemd/user/meridian-staff-session-check.service"
install -D -m 644 deploy/systemd/user/meridian-staff-session-check.timer "$HOME/.config/systemd/user/meridian-staff-session-check.timer"
touch "$CONFIG/staff-session-check.log"
chmod 600 "$CONFIG/staff-session-check.log"
install -D -m 644 deploy/systemd/user/meridian-staff-session-check.service.d/10-output.conf "$HOME/.config/systemd/user/meridian-staff-session-check.service.d/10-output.conf"
systemctl --user daemon-reload
# One manual positive-control health check BEFORE the unattended live test.
systemctl --user start meridian-staff-session-check.service
tail -n 30 "$CONFIG/staff-session-check.log"
sudo loginctl enable-linger administrator
loginctl show-user administrator -p Linger
systemctl --user enable --now meridian-staff-session-check.timer
systemctl --user list-timers --all meridian-staff-session-check.timer
systemctl --user status meridian-staff-session-check.timer --no-pager
```

The installed unit runs a separate disposable tools container. It includes no web client secrets. `OnCalendar` fires every 60 seconds; a oneshot service cannot overlap itself, and the database lock also excludes independent manual runs. Slow runs can skip minute activations while still active. `TimeoutStartSec=300` bounds the whole process; failed transactions roll back, and a later scheduled run retries. A failed LDAP check makes the oneshot exit nonzero; the calendar timer still attempts the next run. See [systemd.timer](https://www.freedesktop.org/software/systemd/man/latest/systemd.timer.html).

After a planned APP01 reboot, without any interactive login first, check from another machine that the site is up, then reconnect and confirm `Linger=yes`, the existing app boot owner, an enabled/active timer, and new successful job journal entries. Do not replace the web's existing boot mechanism. Use these status/log commands at any time:

```bash
systemctl --user status meridian-staff-session-check.service meridian-staff-session-check.timer --no-pager
systemctl --user list-timers --all meridian-staff-session-check.timer
journalctl --user -u meridian-staff-session-check.service --since '10 minutes ago' --no-pager -o cat
tail -n 50 "$HOME/.config/meridian-rentals/staff-session-check.log"
podman ps --filter name=meridian-staff-session-check --format '{{.Names}} {{.Status}}'
```

## Unattended live acceptance and measured latency

Use clocks synchronized on RENTALS-DC01 and APP01. Use the **same DC the job reads**. Ensure `demo.warehouse.jit` is directly under the Staff OU, has a unique existing issuer/subject/GUID binding, has no coordinator group and no other nested path retaining Warehouse membership. No account is created or modified in live AD by Codex.

On an authorized Windows AD administration machine, prepare the membership and sign-in:

```powershell
Import-Module ActiveDirectory
$dc = 'rentals-dc01.ad.meridianstarlabs.com'
$sam = 'demo.warehouse.jit'
Add-ADGroupMember -Server $dc -Identity 'GG-Warehouse' -Members $sam
$user = Get-ADUser -Server $dc -Identity $sam -Properties ObjectGUID
$user | Select-Object SamAccountName, ObjectGUID, DistinguishedName
Get-ADGroupMember -Server $dc -Identity 'GG-Warehouse' -Recursive | Where-Object ObjectGUID -eq $user.ObjectGUID
```

In an InPrivate browser, sign in through Meridian with the AD password and OTP. If Keycloak cached the previous missing-group state, refresh its existing LDAP/group cache view as documented in the JIT guide; do not weaken MFA or manually provision a Meridian/Keycloak user. Verify Warehouse access and leave that tab open. Keep the existing coordinator and a customer session open as controls. Record the local Meridian user ID from the existing metadata query, using the trusted subject/binding rather than email for revocation.

On Windows remove the group on RENTALS-DC01 and record UTC timestamps. Do **not** run Meridian's manual revocation script, start the oneshot, or trigger the timer manually afterward:

```powershell
$removeStartedUtc = (Get-Date).ToUniversalTime().ToString('o')
Remove-ADGroupMember -Server $dc -Identity 'GG-Warehouse' -Members $sam -Confirm:$false
$removedUtc = (Get-Date).ToUniversalTime().ToString('o')
if (Get-ADGroupMember -Server $dc -Identity 'GG-Warehouse' -Recursive | Where-Object ObjectGUID -eq $user.ObjectGUID) {
  throw 'A nested path still grants Warehouse; remove that path before this test can establish loss.'
}
[pscustomobject]@{ RemoveStartedUTC=$removeStartedUtc; RemoveCompletedUTC=$removedUtc }
```

Wait for the already-enabled timer. On APP01, inspect the private checker log (reading it does not trigger the job). With the verified output override, the journal contains systemd lifecycle messages and the checker JSON is in this file:

```bash
grep '"event":"staff_sessions_revoked"' "$HOME/.config/meridian-rentals/staff-session-check.log" | tail -n 10
```

Record the matching local user ID, `time`, `reason`, session count and timer activation. Expected reason is `unsupported_or_conflicting_groups`. Refresh the existing Warehouse tab and its detail page: both must lose staff access. A valid direct staff action submitted with that old session must make no rental change. A new AD-password/OTP sign-in must remain denied even if Keycloak still publishes cached Warehouse groups. The coordinator and customer controls must remain usable. No passwords, session cookies, OTP setup material or HAR files should be exported into test notes.

Verify the identity and binding still exist and no applicable active session remains, by local user ID (not by email):

```bash
read -r -p 'Recorded local Meridian user ID: ' CHECK_USER_ID
printf '%s' "$CHECK_USER_ID" | podman run --rm -i --network host --env-file "$WEB_ENV" \
  -v "$KEYCLOAK_CA:/etc/meridian/keycloak-root.crt:ro,z" "$TOOLS_IMAGE" \
  node --input-type=module -e '
    import pg from "pg"; let id=""; for await(const p of process.stdin) id+=p;
    const c=new pg.Client({connectionString:process.env.DATABASE_URL});
    try { await c.connect();
      const {rows}=await c.query(`SELECT u.id,u.role,a.account_id AS subject,a.issuer,a.ad_object_guid,
        (SELECT count(*)::int FROM auth_sessions s WHERE s.user_id=u.id AND s.staff_issuer=a.issuer
          AND s.staff_subject=a.account_id AND s.expires_at>now()) AS active_staff_sessions
        FROM app_users u JOIN auth_accounts a ON a.user_id=u.id
        WHERE u.id=$1 AND a.provider_id=$2`,[id.trim(),"keycloak"]);
      console.log(JSON.stringify(rows,null,2));
      if(rows.length!==1 || !rows[0].ad_object_guid || rows[0].active_staff_sessions!==0) process.exitCode=1;
    } catch { console.error("Metadata verification failed"); process.exitCode=1; } finally {await c.end();}'
```

For latency, enter the DC's removal-completed UTC timestamp and the revocation event's JSON `time` locally. Both are non-secret timestamps:

```bash
read -r -p 'DC RemoveCompletedUTC: ' REMOVED_UTC
read -r -p 'Revocation event time (UTC): ' REVOKED_UTC
node -e 'const a=Date.parse(process.argv[1]),b=Date.parse(process.argv[2]); if(!Number.isFinite(a)||!Number.isFinite(b)||b<a) process.exit(1); console.log("Observed removal-to-revocation seconds:", (b-a)/1000)' \
  "$REMOVED_UTC" "$REVOKED_UTC"
```

The target is the **next successful scheduled check after membership reaches this DC**, normally the next minute tick plus lookup/commit time. It is not a guarantee of 60 seconds from a change made on another replica, during a directory outage, or while a previous job remains active. If the account remains eligible through a nested path, removing one direct membership must not revoke it. Report the actual measurement and failures/retries, rather than substituting the configured timer interval.

## Rollback

Stop the timer before restoring a web version that lacks fresh-directory login checks. Keep the additive migration and all identity/history rows; do not restore an old database over newer rentals. Already-revoked sessions stay revoked and require a new login.

```bash
systemctl --user disable --now meridian-staff-session-check.timer
systemctl --user stop meridian-staff-session-check.service
podman rm -f --ignore meridian-staff-session-check
read -r -p 'Saved revocation-backup directory: ' BACKUP
CONFIG="$HOME/.config/meridian-rentals"
WEB_ENV="$CONFIG/app.directory.env"
cp -p "$BACKUP/app.directory.env" "$WEB_ENV"
# If the previous launcher was Quadlet:
if test -f "$BACKUP/quadlet-path"; then
  QUADLET="$(cat "$BACKUP/quadlet-path")"
  APP_UNIT="$(cat "$BACKUP/app-unit")"
  cp -p "$BACKUP/app.container" "$QUADLET"
  systemctl --user daemon-reload
  systemctl --user restart "$APP_UNIT"
fi
```

For a regular start-by-name service instead:

```bash
APP_UNIT="$(cat "$BACKUP/app-unit")"
systemctl --user stop "$APP_UNIT"
podman rm -f meridian-rentals-app
podman rename meridian-rentals-app-pre-directory meridian-rentals-app
systemctl --user start "$APP_UNIT"
```

For restart-policy startup instead:

```bash
podman stop meridian-rentals-app
podman rm meridian-rentals-app
podman rename meridian-rentals-app-pre-directory meridian-rentals-app
podman start meridian-rentals-app
```

If an older launcher removed the previous container on stop, recreate it from the saved `old-image`, original web env and original Keycloak CA mount before starting the old launcher. Recheck web health and its boot owner. Do not drop GUID columns to roll back. Keep the private env backups and secret until rollback is accepted; then remove the retired checker login/secret only after confirming nothing still uses them. Revocation is not active while the timer is disabled; the old JIT build again depends on Keycloak's group-cache view.

## Local validation and live status

- `npm test`: **121 tests passed in seven files**, using an isolated temporary PostgreSQL 18 cluster at `127.0.0.1:55434`. The cluster was stopped afterward; no existing database was reset. Coverage includes group removal, role/identity preservation, customer and eligible staff retention, LDAP failure/retry, GUID migration/backfill, job overlap and both login/revocation race orders.
- `npm run typecheck`, `npm run lint`, and `npm run build`: passed. Better Auth remains 1.7.30; only ldapts and its required type-support dependency were added.
- `npx vitest run --config vitest.auth.config.mts`: **53 tests passed** without PostgreSQL. This includes real local TLS sockets rejecting an untrusted CA and a wrong hostname before LDAP credentials are sent. OpenSSL generates temporary certificates/keys for those tests; no key/password fixtures are committed. On Windows the tests use Git for Windows OpenSSL; on other systems provide `openssl` on PATH.
- Runbook Bash blocks were syntax checked. Image builds, user systemd/reboot behavior and all VM setup commands remain unexecuted here.

Local directory-success responses are mocked. The operator subsequently confirmed that removing `demo.warehouse.jit` from `GG-Warehouse` caused the scheduled timer to revoke its active session and the open staff tab lost access on refresh. No numerical removal/revocation timestamps were supplied, so elapsed live latency is not asserted. Nested-group and reboot tests were not separately reported. See the clean-release reconciliation for the verified runtime configuration and build-path evidence.
