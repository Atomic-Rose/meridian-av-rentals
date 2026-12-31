# Meridian AV Rentals

A full-stack demo of an equipment-rental workflow. Customers request a quote. A coordinator prices it. The customer accepts, which reserves specific units. The warehouse checks asset tags, records the pickup, and records each unit's condition at return.

It is built with Next.js (App Router), TypeScript, Tailwind, PostgreSQL through `pg`, and Better Auth with database sessions. The original static prototype is kept in `meridian-av-rentals.html` for reference.

## Run it

### Everything in Docker

```sh
docker compose up --build
```

Then open http://localhost:3000. Compose starts three services:

- PostgreSQL
- a one-shot job that applies `db/migrations/*.sql` and seeds the demo data
- the app

Data lives in the `pgdata` volume, so it survives restarts. If port 3000 is busy, set `APP_PORT` and set `BETTER_AUTH_URL` to match:

```sh
APP_PORT=3200 BETTER_AUTH_URL=http://localhost:3200 docker compose up --build
```

### Local development

You need Node 22 and Docker.

```sh
docker compose up -d db          # PostgreSQL only, on localhost:5432
cp .env.example .env.local
npm install
npm run db:setup                 # migrate, then seed if the database is empty
npm run dev                      # http://localhost:3000
```

To wipe the database and reseed it, run `npm run db:reset`.

## Demo accounts

All accounts are fictional. The password for every account is `meridian-demo`.

| Email | Role |
| --- | --- |
| `avery@harborline.example` | Customer, Harborline Productions (owns rental #1042, which is picked up) |
| `noor@northwind.example` | Customer, Northwind Studio |
| `jules@juniper.example` | Customer, Juniper Live Events |
| `dana@meridian.example` | Rental coordinator: issues quotes and replaces flagged units |
| `sam@meridian.example` | Warehouse technician: verifies tags, records pickups and returns |

Routes: `/catalog`, `/requests`, and `/requests/[id]` for customers; `/staff/rentals` and `/staff/rentals/[id]` for staff.

For Keycloak-backed staff authentication with just-in-time provisioning, APP01
deployment/rollback commands and the Windows acceptance checklist, see
[the JIT staff runbook](docs/keycloak-staff-jit.md). Eligible AD staff receive a
local account at their first verified Keycloak sign-in. With Keycloak configured,
seeded staff password sessions no longer authorize staff access.

For automatic 60-second AD session checks, immutable objectGUID rollout, the
separate LDAPS CA, least-privilege job credentials and APP01 user timer, see
[the staff-session revocation runbook](docs/staff-session-revocation.md).
For the reconciled APP01 packaging, verified runtime settings and isolated image
smoke test, see [the clean-release handoff](docs/staff-session-release.md).

## Tests

```sh
npm test                 # rules and workflow tests against a separate meridian_test database
npm run test:e2e         # browser tests against a running app; they reset the database in .env.local
```

To run the browser tests, start the app first. Set `E2E_BASE_URL` if it isn't on `BETTER_AUTH_URL`, and set `PW_CHANNEL=chrome` to use installed Chrome. To check persistence, run the suite, restart the app, then run `E2E_AFTER_RESTART=1 npx playwright test 06-after-restart`.

## Where things live

| Path | What it holds |
| --- | --- |
| `db/migrations/` | Numbered SQL files. All schema changes go here. Overlap prevention, status transitions, and custody are enforced by the database. |
| `scripts/` | Migration runner, seed data, and reset. |
| `src/rentals/rules.ts` | Pure rental rules: inclusive day counts, quote math, transitions, and pickup blockers. |
| `src/rentals/workflow.ts` | One transaction per use case. Each checks the role, company ownership, and status. |
| `src/db/queries/` | Parameterized SQL, grouped by table. |
| `src/app/actions/` | Server actions: validate input, call the workflow, then revalidate. |
| `src/app/`, `src/components/` | Routes and UI. |

## Deploying to two VMs (Caddy + PostgreSQL)

- **Database VM:** run PostgreSQL 16 or later, and allow connections only from the app VM. From any machine with this repo, run `DATABASE_URL=… npm run db:setup` once, and again after adding migrations. The `tools` image does the same thing: `docker build --target tools`.
- **App VM:** build the server with `docker build --target runner -t meridian-app .`, or run `npm run build` and use `.next/standalone/server.js`. Copy `public/` and `.next/static/` next to `server.js` if you aren't using Docker. Set these environment variables:
  - `DATABASE_URL=postgres://user:pass@db-vm:5432/meridian`
  - `BETTER_AUTH_SECRET`: a long random value
  - `BETTER_AUTH_URL`: the public https origin
- **Caddy** terminates TLS and proxies to the app:

  ```
  rentals.example.com {
      reverse_proxy 127.0.0.1:3000
  }
  ```

  Pages stream, so leave response buffering off, which is Caddy's default.

Payment, email, and public deployment are out of scope for this demo.
