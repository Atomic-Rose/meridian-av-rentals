# APP01 clean-release reconciliation

This release reconciles `feature/staff-session-revocation` at `e0cb068` with the working APP01 build. The local checkout was clean. The temporary diagnostics reported on APP01 were not present in this checkout, and `src/lib/auth.ts`, `src/lib/staff-auth.ts`, and `src/lib/staff-callback.ts` are unchanged from that commit. No authentication/authorization checks, GUID binding, LDAP group rules, session proof, locking, revocation logic, MFA flow, customer login, schema or timer interval are changed by this release.

## Verified build path and incident conclusion

The accepted APP01 packaging changes are reproduced exactly:

```diff
 # next.config.ts
 output: "standalone",
+serverExternalPackages: ["ldapts"],

 # Dockerfile, immediately after the standalone copy
+COPY --from=deps --chown=node:node /app/node_modules/ldapts ./node_modules/ldapts
+COPY --from=deps --chown=node:node /app/node_modules/strict-event-emitter-types ./node_modules/strict-event-emitter-types
```

Next uses Node's package loader for ldapts. The runner receives both complete package directories from the existing `npm ci` stage, including the CommonJS and ESM entry points; it does not install a second dependency tree in the runner. Package versions and the lockfile remain unchanged.

**The confirmed sign-in fix was correcting the truncated `GG-Rental-Staff` distinguishedName.** The original bundled image was not retested after that correction. Native Node package loading is therefore the verified build path, **not a proven cause of the sign-in failure**. Do not describe bundling as the established root cause or weaken directory authorization to compensate for a bad DN.

## Repeatable runner image smoke test

From the repository root, build a new local image and test it without deploying anything:

```bash
npm run test:image -- podman localhost/meridian-rentals:staff-revocation-release --build
```

Or test an already built local image:

```bash
npm run test:image -- podman localhost/meridian-rentals:staff-revocation-release
```

For local Docker Desktop use `docker` in place of `podman`. The script checks the two package versions against `package-lock.json`, checks the packaged payloads, runs `require("ldapts")` in CommonJS and `await import("ldapts")` in ESM, and requires a usable `Client` export. Both Node modes run as UID 1000 in separate, disposable, read-only containers with networking disabled, without env files, secrets, ports or host mounts. It does not start the web server, connect to LDAP/PostgreSQL, touch existing containers or trigger the checker. Nonzero build/load/assertion failures fail the smoke test.

## Operator-confirmed APP01 settings

These are non-secret runtime values supplied by the operator after successful testing. Keep the full DNs intact, especially the coordinator DN's final components. `STAFF_LDAP_BASE_DN` is the **Groups OU** for the recursive group search, not the domain root or Staff OU.

| Setting | Confirmed value |
| --- | --- |
| `STAFF_LDAP_BASE_DN` | `OU=Groups,OU=Rentals,DC=ad,DC=meridianstarlabs,DC=com` |
| `STAFF_LDAP_USERS_DN` | `OU=Staff,OU=Rentals,DC=ad,DC=meridianstarlabs,DC=com` (one-level user search) |
| `STAFF_LDAP_COORDINATOR_DN` | `CN=GG-Rental-Staff,OU=Groups,OU=Rentals,DC=ad,DC=meridianstarlabs,DC=com` |
| `STAFF_LDAP_WAREHOUSE_DN` | `CN=GG-Warehouse,OU=Groups,OU=Rentals,DC=ad,DC=meridianstarlabs,DC=com` |
| LDAPS endpoint | `ldaps://rentals-dc01.ad.meridianstarlabs.com:636` |
| Web env | `/home/administrator/.config/meridian-rentals/app.directory.env` |
| Checker env | `/home/administrator/.config/meridian-rentals/staff-session-check.env` |
| Private checker log | `/home/administrator/.config/meridian-rentals/staff-session-check.log`, mode **0600** |

`app.directory.env` is the **complete web-container env file**, not an overlay loaded alongside `app.keycloak.env`. It retains the web runtime's `meridian_app` database identity, Keycloak settings, Better Auth secret, directory settings and the existing trust/mount paths. `staff-session-check.env` is separate and uses `meridian_session_checker`; it must not inherit the web application's Keycloak or Better Auth secrets. Keep both env files private and outside Git. No actual env file or log is included in the release or image build context.

Keep the separate Keycloak HTTPS and DC LDAPS CA inputs and existing Podman secret mount. Do not combine the checker and web credentials or disable certificate/hostname validation. The full initial migration, permissions and rollout procedure is in [the revocation runbook](staff-session-revocation.md); reconciliation itself adds **no migration** beyond the already-applied 006.

## Private checker output override

The operator-confirmed user-service drop-in is:

```text
~/.config/systemd/user/meridian-staff-session-check.service.d/10-output.conf
```

Its versioned, non-secret template is [10-output.conf](../deploy/systemd/user/meridian-staff-session-check.service.d/10-output.conf):

```ini
[Service]
StandardOutput=append:%h/.config/meridian-rentals/staff-session-check.log
StandardError=inherit
```

For the administrator user manager, `%h` resolves to `/home/administrator`. Both stdout and stderr go to the same private append log. Systemd lifecycle messages still appear in the journal; the checker's JSON revocation records are in this file.

For a future installation only (the working APP01 override is already present), provision the file before using the drop-in. `touch` preserves existing content:

```bash
umask 077
mkdir -p "$HOME/.config/meridian-rentals"
touch "$HOME/.config/meridian-rentals/staff-session-check.log"
chmod 600 "$HOME/.config/meridian-rentals/staff-session-check.log"
install -D -m 644 deploy/systemd/user/meridian-staff-session-check.service.d/10-output.conf \
  "$HOME/.config/systemd/user/meridian-staff-session-check.service.d/10-output.conf"
```

This task does not execute these host commands, reload units, restart services or replace the working APP01 container. Read-only status checks for an operator are:

```bash
systemctl --user status meridian-staff-session-check.timer --no-pager
systemctl --user list-timers --all meridian-staff-session-check.timer
stat -c '%a %n' "$HOME/.config/meridian-rentals/staff-session-check.log"
tail -n 30 "$HOME/.config/meridian-rentals/staff-session-check.log"
```

Do not attach private env files, full checker logs or temporary `[staff-auth]` diagnostic patches to the release. Ignore rules also exclude deployment env filenames and `*.log` from Git and the Docker build context.

## Live acceptance and deployment diff

The operator confirmed that removing `demo.warehouse.jit` from `GG-Warehouse` caused the **scheduled timer**, without manual revocation, to revoke its active Meridian session. The open staff tab lost access on refresh. This is reported live evidence; this reconciliation did not repeat or disturb that test. No numerical removal/revocation timestamps were supplied, so no elapsed latency is invented. Nested-group and reboot tests were not separately reported in this handoff.

| Compared with branch commit `e0cb068` | Clean-release change |
| --- | --- |
| Runner packaging | The accepted two COPY lines and one external-package setting |
| Image validation | Repeatable offline CJS/ESM smoke test and `test:image` command |
| Auth/authorization source | No change to the three auth files; APP01 diagnostic edits excluded |
| Private runtime configuration | Correct Groups OU and full role DNs documented; full web/checker env files stay separate and untracked |
| Checker output | Versioned template matches the already-working `10-output.conf`; private log stays untracked |
| Schema, timer, live services | No new migration or timer behavior; running APP01 container/timer left untouched |

To reconcile APP01's working tree later, preserve its private configuration and exclude **only** the reviewed temporary diagnostics in the three auth files; the accepted packaging changes are already in this release. Do not blindly discard other local edits or overwrite env files. There is no deployment/restart action to run as part of this reconciliation.

## Clean-release validation

- Production runner image built successfully in local Docker Desktop from the existing `npm ci` stage, including Next.js's production build.
- The finalized image smoke script passed CommonJS, ESM, lockfile-version and package-payload checks inside the Linux runner image.
- `npm test`: **121 tests passed in seven files**, using an isolated temporary PostgreSQL 18 cluster on `127.0.0.1:55435`; it was stopped afterward. Existing databases were not reset.
- `npm run typecheck`, `npm run lint`, `node --check scripts/smoke-runner-image.mjs` and `git diff --check`: passed. The two release/runbook documents' Bash blocks were syntax checked.
- The three auth files and `package-lock.json` match `e0cb068`; no temporary auth diagnostics, private env files or logs are staged for release.

The local commit ID is reported in the handoff response. No push, merge, remote deployment, container replacement, timer change or live AD action was performed. The image smoke test is independent of AD/Keycloak credentials and does not replace the operator's reported live authorization acceptance test.
