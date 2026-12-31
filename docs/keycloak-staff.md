# Keycloak staff demo handoff

> Historical manual-provisioning rollout for commit `4fe69a0`. The current
> [JIT staff runbook](keycloak-staff-jit.md) supersedes the provisioning, group-change
> and deployment instructions below. Do not run the manual provisioner for new AD
> staff on the JIT version. The original runtime secret-entry instructions remain
> useful if configuring a new environment.

Deployment is manual. These commands have not been run on the VMs. Keep the public origin `https://rentals.meridianstarlabs.com`, staff route `/staff/rentals`, and callback `/api/auth/callback/keycloak`.

## Authentication and authorization

The lockfile pins Better Auth **1.7.30**. Implementation was checked against the installed `plugins/generic-oauth/providers/keycloak`, Generic OAuth types/implementation, OAuth callback/account resolution, `validateUserInfo`, session DB hooks and endpoint dispatch. This release registers the Keycloak helper through `genericOAuth` and starts it with `signInSocial` (provider `keycloak`). See [Better Auth Generic OAuth](https://better-auth.com/docs/plugins/generic-oauth); installed code is the authority for this change.

Set all three `KEYCLOAK_*` variables at **runtime**, not image build time. Partial configuration fails closed. With none set, the original local password demo remains available. With Keycloak configured:

- Customer password sign-in stays available. Staff password sign-in cannot create a new session. Staff password sessions created before deployment have no OIDC proof and cannot load staff pages or invoke staff actions.
- Provisioned `auth_accounts` rows bind provider `keycloak`, realm issuer and immutable `sub` to a local user. Unique indexes prevent ambiguous Keycloak subjects or multiple Keycloak bindings for one user. No email-based linking, explicit linking or staff signup is enabled. `requestSignUp: true` cannot override `disableSignUp`.
- The provider uses authorization code, S256 PKCE, state, verified ID tokens and nonce binding. Discovery/JWKS verification must be available. The configured issuer is also pinned against the verified ID token. Fresh HTTPS UserInfo must have a subject matching that ID token. Failures deny sign-in. Client-submitted ID-token sign-in cannot receive a staff session because the policy requires the code callback.
- Fresh UserInfo groups map exactly `GG-Rental-Staff` → `coordinator`, or `GG-Warehouse` → `warehouse`. Neither or both deny access. `GG-Rental-Managers` alone grants nothing; it does not override either supported role. The mapped role must equal the local provisioned role. Unverified AD email is accepted for an already-bound subject; email does not select or link an identity.
- Better Auth does not itself record the session's provider. A successful validation adds a one-use, request-local proof consumed by the session creation hook. Only that new session receives `staff_issuer`, `staff_subject` and `staff_role`. Existing account ownership alone is never proof of the current sign-in method.
- Every `getCurrentActor` call reads the current local role and checks the session's exact issuer/subject/role against its account binding. Both staff pages and all rental server actions use this function. Workflow role/company/status checks still apply, including customer denial and coordinator/warehouse separation.
- Tokens are used transiently, not persisted to provisioned accounts (`updateAccountOnSignIn: false`); no account cookie is enabled. Auth library logging is disabled to avoid logging provider response details. The UI shows a generic sign-in failure. Do not log callback request bodies, cookies, Authorization headers or full callback query strings in external diagnostics.

**Group changes:** the next new Keycloak sign-in fetches current groups. Existing sessions retain their grant for at most **eight hours from original creation**, even if Better Auth rolls the session expiry forward. Local role or account binding changes deny access on the next request. Keycloak logout, AD group edits and Keycloak session revocation do not themselves revoke Meridian's database session. Sign out of Meridian before testing a new sign-in. AD federation/group cache synchronization may delay what Keycloak reports; confirm its UserInfo before diagnosing Meridian.

**Immediate revocation:** run the command below for the local user ID. It deletes all of that user's Meridian sessions, including password sessions. The next page/action request is denied; an already-running action may finish. Also remove the AD group or account binding if the identity must not sign in again. There is no Keycloak backchannel logout integration in this demo.

```bash
podman run --rm --network host --env-file "$ENV_FILE" \
  -v "$CA_FILE:/etc/meridian/keycloak-root.crt:ro,z" \
  localhost/meridian-rentals-tools:keycloak \
  node scripts/revoke-staff-sessions.mjs staff_demo_coordinator
```

## APP01 preparation and private runtime environment

Run as **administrator** in a Bash login shell on APP01, in the reviewed repository checkout. Use rootless `podman`, not `sudo podman`. Do not enable shell tracing (`set -x`). The host needs Python 3 for private env-file editing. Retain the existing `DATABASE_URL` and `BETTER_AUTH_SECRET`; do not regenerate them.

```bash
set -euo pipefail
umask 077
ENV_FILE="$HOME/.config/meridian-rentals/app.env"
CA_FILE="$HOME/.config/meridian-rentals/keycloak-root.crt"
BACKUP="$HOME/.config/meridian-rentals/keycloak-backup-$(date +%Y%m%d%H%M%S)"
mkdir -p "$BACKUP"
test -f "$ENV_FILE"
test -r "$CA_FILE"
cp -p "$ENV_FILE" "$BACKUP/app.env"
chmod 600 "$ENV_FILE" "$BACKUP/app.env"
podman inspect --format '{{.Image}}' meridian-rentals-app > "$BACKUP/old-image"
podman image tag "$(cat "$BACKUP/old-image")" localhost/meridian-rentals:pre-keycloak
# Discover the existing boot owner without dumping container environment/secrets.
podman inspect --format '{{index .Config.Labels "PODMAN_SYSTEMD_UNIT"}}' meridian-rentals-app
systemctl --user list-unit-files --type=service --no-pager
loginctl show-user administrator -p Linger
```

Record which existing unit owns the app. Do not replace the boot mechanism with a second competing service. The replacement instructions below handle an existing Quadlet, a regular user systemd service, or `podman-restart.service`.

This prompts for the client secret with echo disabled, writes it directly to a private file, and never places it in shell history, command arguments or output. Enter the current `meridian-staff` confidential client secret locally; do not share it in chat. The prompt assumes a single-line secret (Keycloak's generated secrets are suitable).

```bash
export ENV_FILE
python3 - <<'PY'
import getpass, os, pathlib, tempfile
p = pathlib.Path(os.environ['ENV_FILE'])
secret = getpass.getpass('Keycloak meridian-staff client secret: ')
if not secret or any(c in secret for c in '\r\n\0'):
    raise SystemExit('Invalid secret')
values = {
    'BETTER_AUTH_URL': 'https://rentals.meridianstarlabs.com',
    'KEYCLOAK_ISSUER': 'https://id.meridianstarlabs.com/realms/rentals-staff',
    'KEYCLOAK_CLIENT_ID': 'meridian-staff',
    'KEYCLOAK_CLIENT_SECRET': secret,
    'NODE_EXTRA_CA_CERTS': '/etc/meridian/keycloak-root.crt',
    'HOSTNAME': '127.0.0.1',
    'PORT': '3000',
}
lines = [s for s in p.read_text().splitlines() if s.split('=',1)[0] not in values]
fd, name = tempfile.mkstemp(dir=p.parent)
with os.fdopen(fd, 'w') as out:
    out.write('\n'.join(lines + [k+'='+v for k,v in values.items()])+'\n')
os.replace(name, p)
PY
# Public certificate only: container's unprivileged node user must be able to read it.
chmod 644 "$CA_FILE"
```

Use a read-only SELinux shared-label bind mount `:ro,z` because the tools and app may both read this certificate. Only the public CA PEM is mounted, never a private key. `NODE_EXTRA_CA_CERTS` is read at Node startup, so changing it requires container replacement/restart. Leave TLS verification enabled: never set `NODE_TLS_REJECT_UNAUTHORIZED=0`, use `curl -k`, or disable provider verification.

## Build, verify CA, migrate and provision

```bash
podman build --target runner -t localhost/meridian-rentals:keycloak .
podman build --target tools -t localhost/meridian-rentals-tools:keycloak .
# Verify the same trust configuration inside Node, before touching the running app.
podman run --rm --network host --env-file "$ENV_FILE" \
  -v "$CA_FILE:/etc/meridian/keycloak-root.crt:ro,z" \
  localhost/meridian-rentals-tools:keycloak \
  node --input-type=module -e '
    const r = await fetch(process.env.KEYCLOAK_ISSUER + "/.well-known/openid-configuration");
    if (!r.ok || (await r.json()).issuer !== process.env.KEYCLOAK_ISSUER) process.exit(1);
    console.log("Trusted discovery and expected issuer OK");'
```

Before migration, take your normal PostgreSQL backup. For a local artifact using the existing connection configuration, this avoids putting the database credential in command arguments (the tools image installs PostgreSQL client utilities only in this disposable container):

```bash
podman run --rm --network host --env-file "$ENV_FILE" --user 0 \
  -v "$BACKUP:/backup:rw,Z" \
  localhost/meridian-rentals-tools:keycloak sh -ec \
  'apk add --no-cache postgresql-client >/dev/null; node --input-type=module -e '\''
    import { spawnSync } from "node:child_process";
    const u = new URL(process.env.DATABASE_URL);
    const env = { ...process.env, PGHOST:u.hostname, PGPORT:u.port || "5432",
      PGUSER:decodeURIComponent(u.username), PGPASSWORD:decodeURIComponent(u.password),
      PGDATABASE:decodeURIComponent(u.pathname.slice(1)) };
    for (const [key,value] of u.searchParams) env["PG"+key.toUpperCase()] = value;
    const r = spawnSync("pg_dump", ["-Fc", "-f", "/backup/before-keycloak.dump"], {env, stdio:"inherit"});
    process.exit(r.status ?? 1);'\'''
test -s "$BACKUP/before-keycloak.dump"
# Apply only numbered migrations. Do not reset or reseed a deployed database.
podman run --rm --network host --env-file "$ENV_FILE" \
  -v "$CA_FILE:/etc/meridian/keycloak-root.crt:ro,z" \
  localhost/meridian-rentals-tools:keycloak npm run db:migrate
```

Migration `005_staff_oidc.sql` only adds nullable columns and partial unique indexes. It does not alter rentals, customers, credentials or existing sessions. Duplicate pre-existing Keycloak bindings cause the migration to fail transactionally instead of guessing ownership. Review/repair those manually if you have experimental rows.

In the Keycloak admin console, look up each account's immutable User ID (the same `sub` returned by UserInfo) and its AD-managed email. Do not use the AD username as `sub`. Create the following file **outside the repository**, replace the capitalized placeholders, and use exactly the issuer shown. These are identity metadata, not credentials; no passwords or tokens are needed. The suggested local IDs create separate staff users, preserving seeded users and their rental history.

```bash
IDENTITIES="$HOME/.config/meridian-rentals/staff-identities.json"
cat > "$IDENTITIES" <<'JSON'
[
  {
    "id": "staff_demo_coordinator",
    "name": "Demo Coordinator",
    "email": "REPLACE_WITH_COORDINATOR_AD_EMAIL",
    "issuer": "https://id.meridianstarlabs.com/realms/rentals-staff",
    "subject": "REPLACE_WITH_COORDINATOR_KEYCLOAK_SUB",
    "role": "coordinator"
  },
  {
    "id": "staff_demo_warehouse",
    "name": "Demo Warehouse",
    "email": "REPLACE_WITH_WAREHOUSE_AD_EMAIL",
    "issuer": "https://id.meridianstarlabs.com/realms/rentals-staff",
    "subject": "REPLACE_WITH_WAREHOUSE_KEYCLOAK_SUB",
    "role": "warehouse"
  }
]
JSON
chmod 600 "$IDENTITIES"
# Edit the four placeholders locally before running this.
podman run --rm -i --network host --env-file "$ENV_FILE" \
  -v "$CA_FILE:/etc/meridian/keycloak-root.crt:ro,z" \
  localhost/meridian-rentals-tools:keycloak \
  node scripts/provision-staff.mjs < "$IDENTITIES"
# Safe rerun: verifies exact bindings; no tokens, credentials or duplicate users created.
podman run --rm -i --network host --env-file "$ENV_FILE" \
  -v "$CA_FILE:/etc/meridian/keycloak-root.crt:ro,z" \
  localhost/meridian-rentals-tools:keycloak \
  node scripts/provision-staff.mjs < "$IDENTITIES"
```

Provisioning is one transaction with an advisory lock shared with migrations. It refuses conflicting email ownership, subjects, issuers, local roles and customer accounts; it never auto-links an email. The script requires one coordinator and one warehouse identity. Administrative role/identity reassignment should be a separately reviewed operation, followed by session revocation, rather than changing this JSON to take over a binding.

## Replace the app while preserving boot startup

Choose **one** branch based on the existing boot owner discovered above. Save `BACKUP` somewhere private for rollback. All branches keep host networking, the container name, localhost binding and the existing Caddy configuration. No VM commands are executed by Codex.

### A. Existing rootless Quadlet

Read the unit name from the earlier output (for example `meridian-rentals-app.service`). `SourcePath` should point to its `.container` source. This edits only its image, env and CA mount, leaving its existing dependencies and `[Install]` boot target intact.

```bash
read -r -p 'Existing app systemd unit name: ' APP_UNIT
QUADLET="$(systemctl --user show "$APP_UNIT" -p SourcePath --value)"
test -f "$QUADLET"
test "${QUADLET##*.}" = container
grep -Eq '^ContainerName=meridian-rentals-app[[:space:]]*$' "$QUADLET"
grep -Eq '^Network=host[[:space:]]*$' "$QUADLET"
cp -p "$QUADLET" "$BACKUP/app.container"
printf '%s\n' "$APP_UNIT" > "$BACKUP/app-unit"
printf '%s\n' "$QUADLET" > "$BACKUP/quadlet-path"
export QUADLET CA_FILE
python3 - <<'PY'
import os, pathlib
p=pathlib.Path(os.environ['QUADLET']); out=[]; section=''; found=False
for line in p.read_text().splitlines():
    if line.startswith('['):
        section=line.strip()
        out.append(line)
        if section=='[Container]':
            found=True
            out += ['Image=localhost/meridian-rentals:keycloak',
                    'EnvironmentFile='+os.environ['ENV_FILE'],
                    'Environment=HOSTNAME=127.0.0.1',
                    'Environment=PORT=3000',
                    'Environment=NODE_EXTRA_CA_CERTS=/etc/meridian/keycloak-root.crt',
                    'Volume='+os.environ['CA_FILE']+':/etc/meridian/keycloak-root.crt:ro,z']
        continue
    if section=='[Container]' and (line.startswith(('Image=', 'EnvironmentFile=')) or
        (line.startswith('Environment=') and any(k in line for k in ('HOSTNAME=', 'PORT=', 'NODE_EXTRA_CA_CERTS='))) or
        (line.startswith('Volume=') and '/etc/meridian/keycloak-root.crt' in line)):
        continue
    out.append(line)
if not found: raise SystemExit('Missing [Container] section')
p.write_text('\n'.join(out)+'\n')
PY
systemctl --user daemon-reload
systemctl --user restart "$APP_UNIT"
systemctl --user is-active "$APP_UNIT"
# Generated Quadlet services use the source [Install], not systemctl enable.
test -L "$XDG_RUNTIME_DIR/systemd/generator/default.target.wants/$APP_UNIT"
```

The final check assumes the existing Quadlet uses `WantedBy=default.target`, the usual rootless setup. If it uses another boot target, check that target's generated `*.wants` link instead. If the source's container name/network preflight fails, reconcile those settings with your actual running configuration before proceeding.

### B. Existing regular user systemd service (including generated Podman units)

Keep the same enabled service. A small override makes it start the replacement by name; this avoids a generated `--new` service recreating the old image/flags. Back up the old container. The override clears old lifecycle commands that may remove/recreate it.

```bash
read -r -p 'Existing app systemd unit name: ' APP_UNIT
case "$(systemctl --user show "$APP_UNIT" -p SourcePath --value)" in
  *.container) echo 'Use branch A for a Quadlet'; exit 1 ;;
esac
systemctl --user is-enabled "$APP_UNIT"
printf '%s\n' "$APP_UNIT" > "$BACKUP/app-unit"
DROPIN="$HOME/.config/systemd/user/$APP_UNIT.d/90-keycloak.conf"
test ! -e "$DROPIN"
systemctl --user stop "$APP_UNIT"
# Some generated services remove containers on stop. The old image tag is retained regardless.
if podman container exists meridian-rentals-app; then
  podman rename meridian-rentals-app meridian-rentals-app-pre-keycloak
fi
podman create --name meridian-rentals-app --network host \
  --env-file "$ENV_FILE" \
  -v "$CA_FILE:/etc/meridian/keycloak-root.crt:ro,z" \
  localhost/meridian-rentals:keycloak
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
printf '%s\n' "$DROPIN" > "$BACKUP/dropin-path"
systemctl --user daemon-reload
systemctl --user start "$APP_UNIT"
systemctl --user is-active "$APP_UNIT"
systemctl --user is-enabled "$APP_UNIT"
```

### C. Existing restart-policy boot service, with no app-specific unit

Use this only if the app is already managed by the rootless `podman-restart.service`, not a Quadlet or another service.

```bash
systemctl --user is-enabled podman-restart.service
podman stop meridian-rentals-app
podman rename meridian-rentals-app meridian-rentals-app-pre-keycloak
podman run -d --name meridian-rentals-app --network host --restart=always \
  --env-file "$ENV_FILE" \
  -v "$CA_FILE:/etc/meridian/keycloak-root.crt:ro,z" \
  localhost/meridian-rentals:keycloak
systemctl --user is-enabled podman-restart.service
```

If none of A/B/C describes the current boot setup, identify its actual launcher and apply the same image/env/mount flags there before replacing anything. A restart policy alone is not proof that a rootless container starts at boot. See [Podman run restart behavior](https://docs.podman.io/en/latest/markdown/podman-run.1.html) and [Quadlet startup](https://docs.podman.io/en/stable/markdown/podman-systemd.unit.5.html).

## Health and reboot checks

```bash
podman ps --filter name=meridian-rentals-app --format '{{.Names}} {{.Status}}'
podman exec meridian-rentals-app node --input-type=module -e '
  import { access } from "node:fs/promises";
  if (process.env.HOSTNAME !== "127.0.0.1" || process.env.NODE_EXTRA_CA_CERTS !== "/etc/meridian/keycloak-root.crt") process.exit(1);
  await access(process.env.NODE_EXTRA_CA_CERTS);
  const r = await fetch(process.env.KEYCLOAK_ISSUER + "/.well-known/openid-configuration");
  if (!r.ok || (await r.json()).issuer !== process.env.KEYCLOAK_ISSUER) process.exit(1);
  console.log("Runtime trust, issuer and localhost binding configuration OK");'
curl --fail --silent --show-error http://127.0.0.1:3000/sign-in -o /dev/null
# Supply APP01's Caddy public CA file if curl's OS trust store does not already trust it.
curl --fail --silent --show-error https://rentals.meridianstarlabs.com/sign-in -o /dev/null
curl --silent --show-error -o /dev/null -w 'Anonymous staff route: %{http_code}\n' \
  https://rentals.meridianstarlabs.com/staff/rentals
ss -ltn '( sport = :3000 )'
loginctl show-user administrator -p Linger
```

Expect HTTP 200 for sign-in and a sign-in redirect for anonymous staff requests. With streamed Next.js pages, the HTTP response may be 200 with a streamed redirect; confirm the browser reaches sign-in and no rental data renders. Port 3000 must listen only on `127.0.0.1`. Verify `Linger=yes`; if it is not, the existing rootless boot guarantee needs repair (`sudo loginctl enable-linger administrator`).

After browser acceptance, at your chosen maintenance time run `sudo systemctl reboot`. Reconnect to APP01 as administrator and repeat the runtime trust, HTTPS, port and `podman ps` checks. For A/B, also run `systemctl --user is-active "$APP_UNIT"` (set its saved name again after reconnect); for B/C, verify the corresponding unit remains enabled. A reboot test is the definitive check that the replacement still starts automatically.

## Rollback

Keep the additive migration and provisioned rows; they are backward-compatible. Do not reset the database or restore the backup over newer rentals. Rolling back to the old image restores its old staff-password behavior, so use it only as a deliberate return to the previous demo's access policy.

Set `BACKUP` to the directory saved above, restore the old environment privately, and choose the same boot branch. After reconnecting, first restore the shell variables:

```bash
read -r -p 'Saved keycloak-backup directory (absolute path): ' BACKUP
ENV_FILE="$HOME/.config/meridian-rentals/app.env"
test -f "$BACKUP/app.env"
```

```bash
cp -p "$BACKUP/app.env" "$ENV_FILE"
# A: restore the original Quadlet; it will recreate the original image and settings.
QUADLET="$(cat "$BACKUP/quadlet-path")"
APP_UNIT="$(cat "$BACKUP/app-unit")"
cp -p "$BACKUP/app.container" "$QUADLET"
systemctl --user daemon-reload
systemctl --user restart "$APP_UNIT"
```

For B:

```bash
APP_UNIT="$(cat "$BACKUP/app-unit")"
systemctl --user stop "$APP_UNIT"
podman rm -f meridian-rentals-app
if podman container exists meridian-rentals-app-pre-keycloak; then
  podman rename meridian-rentals-app-pre-keycloak meridian-rentals-app
else
  podman create --name meridian-rentals-app --network host --env-file "$ENV_FILE" \
    localhost/meridian-rentals:pre-keycloak
fi
rm -- "$(cat "$BACKUP/dropin-path")"
systemctl --user daemon-reload
systemctl --user start "$APP_UNIT"
```

For C:

```bash
podman stop meridian-rentals-app
podman rm meridian-rentals-app
podman rename meridian-rentals-app-pre-keycloak meridian-rentals-app
podman start meridian-rentals-app
```

Repeat health and boot-owner checks after rollback. Keep the private env/database backups until the demo is accepted; do not attach them to issues or commit them.

## Windows InPrivate acceptance

Use a fresh Edge/Chrome InPrivate window for each identity, or sign out of both Meridian and Keycloak between users. Do not save passwords, copy tokens or export a HAR containing credentials. Staff use **Sign in with staff account**, their AD password and the configured MFA flow.

1. Before deployment, keep one seeded staff password session open in a separate browser profile. After deployment, reload both `/staff/rentals` and a known detail URL. They must deny access. Replay a previously captured staff server-action request in that session (DevTools → Network → request → replay/edit and resend, or its local Copy as fetch); it must make no rental change. Keep any copied request only on that machine and discard it afterward. Also confirm new seeded staff password sign-in fails.
2. Coordinator: complete AD password + MFA; land at `/staff/rentals`; issue a quote for a new customer request. Pickup and return must be denied. Test server actions directly as well as the UI: use valid pickup/return input on a suitable rental and confirm no mutation. Hidden buttons alone do not establish denial.
3. Customer: use the existing password form, submit a request and accept the coordinator's quote. Both staff routes and staff actions must deny access; customer workflow remains usable.
4. Warehouse: complete AD password + MFA; verify tags, record pickup and return on the accepted rental. Issuing a quote on a new request must be denied through both UI and direct action submission. Use separate rentals/states so workflow-state errors do not mask role errors.
5. Managers-only: a Keycloak user with only `GG-Rental-Managers` must fail staff sign-in, and receive no usable staff session. Staff pages/actions deny access. To isolate the group check from the unprovisioned-subject check, temporarily remove supported groups from one provisioned demo user, give it only Managers, synchronize Keycloak's AD cache, revoke its Meridian sessions and retry; restore groups afterward.
6. Repeat the isolated group check with both supported groups, no supported groups, and the opposite supported group from the provisioned role. All must fail. A new unprovisioned subject with a matching local email must not link or sign up, including with `requestSignUp` requested.
7. Change a supported AD group while a session exists: document that the existing grant remains until sign-out/eight-hour cap or explicit revocation. Run the revocation command and confirm the next page/action fails. A new sign-in must use fresh UserInfo groups.
8. Confirm a clean sign-out, generic failure messaging, a second successful sign-in, trusted TLS inside the container, and successful automatic startup after the APP01 reboot.

Use a valid server-action request from an authorized session as the request-shape reference, then execute that action under the denied browser's own session. Production builds can rotate action IDs, so capture requests after replacement. Do not share cookies or CSRF/state material. The automated tests cover the server action gate and existing workflow role checks; AD, MFA, private CA, real Keycloak discovery/JWKS/nonce behavior and reboot startup require these live checks.

## Local verification record

- `npm test`: **53 tests passed** in five files, using an isolated temporary PostgreSQL 18 cluster bound to `127.0.0.1:55432`. The cluster was stopped afterward; existing local databases were not changed. The configured default test database was unavailable, so the run used `TEST_DATABASE_URL` pointing to that isolated instance.
- `npm run typecheck`, `npm run lint`, and `npm run build`: passed. No dependency upgrades.
- `npx vitest run --config vitest.auth.config.mts`: runs the 32 auth policy/request-boundary/rules tests without PostgreSQL. Full tests additionally exercise repeatable provisioning, additive migration against seeded data, Better Auth's real callback/session pipeline with a test provider, and the rental workflow.
- Bash command blocks were syntax checked. Image builds, VM commands, actual identity provisioning, AD/MFA, live Keycloak and reboot behavior were not executed here; complete the lab acceptance checks above before calling the integration deployed.
