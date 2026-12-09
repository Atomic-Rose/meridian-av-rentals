// Seeds fictional demo data: companies, sign-ins for every role, the catalog, units,
// and rental #1042 (picked up, ready to return). Skips if the database already has data.
// Usage: npm run db:seed
import path from "node:path";
import pg from "pg";
import { hashPassword } from "better-auth/crypto";

export const DEMO_PASSWORD = "meridian-demo";

const companies = [
  { id: "harborline", name: "Harborline Productions" },
  { id: "northwind", name: "Northwind Studio" },
  { id: "juniper", name: "Juniper Live Events" },
];

const users = [
  { id: "user_avery", name: "Avery Chen", email: "avery@harborline.example", role: "customer", companyId: "harborline" },
  { id: "user_noor", name: "Noor Haddad", email: "noor@northwind.example", role: "customer", companyId: "northwind" },
  { id: "user_jules", name: "Jules Moreau", email: "jules@juniper.example", role: "customer", companyId: "juniper" },
  { id: "user_dana", name: "Dana Ortiz", email: "dana@meridian.example", role: "coordinator", companyId: null },
  { id: "user_sam", name: "Sam Rivera", email: "sam@meridian.example", role: "warehouse", companyId: null },
];

const products = [
  { id: "camera", name: "Sony FX30 Camera", category: "Cameras", spec: "4K / 120 fps", rateCents: 8500, image: "/images/products/camera.webp" },
  { id: "mic", name: "Wireless Mic Kit", category: "Audio", spec: "Two-channel wireless audio", rateCents: 3500, image: "/images/products/mic.webp" },
  { id: "stream", name: "Livestream Kit", category: "Livestream", spec: "4 HDMI inputs", rateCents: 14000, image: "/images/products/stream.webp" },
];

// Two cameras so a coordinator can swap one in when the other goes to maintenance.
// One Livestream Kit, so it is easy to show two customers competing for the last kit.
const units = [
  { tag: "CAM-014", productId: "camera" },
  { tag: "CAM-015", productId: "camera" },
  { tag: "MIC-021", productId: "mic" },
  { tag: "MIC-022", productId: "mic" },
  { tag: "LIVE-003", productId: "stream" },
];

export async function seed(connectionString = process.env.DATABASE_URL, { log = console.log } = {}) {
  if (!connectionString) throw new Error("DATABASE_URL is not set.");
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    const { rows } = await client.query("SELECT count(*)::int AS count FROM companies");
    if (rows[0].count > 0) {
      log("demo data already present; skipping seed (use npm run db:reset to start over)");
      return;
    }
    const passwordHash = await hashPassword(DEMO_PASSWORD);
    await client.query("BEGIN");

    for (const company of companies) {
      await client.query("INSERT INTO companies (id, name) VALUES ($1, $2)", [company.id, company.name]);
    }
    for (const user of users) {
      await client.query(
        `INSERT INTO app_users (id, name, email, email_verified, role, company_id)
         VALUES ($1, $2, $3, true, $4, $5)`,
        [user.id, user.name, user.email, user.role, user.companyId],
      );
      // Better Auth stores email/password credentials as a 'credential' account.
      await client.query(
        `INSERT INTO auth_accounts (id, user_id, account_id, provider_id, password)
         VALUES ($1, $2, $2, 'credential', $3)`,
        [`acct_${user.id}`, user.id, passwordHash],
      );
    }
    for (const [index, product] of products.entries()) {
      await client.query(
        `INSERT INTO products (id, name, category, spec, daily_rate_cents, image_path, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [product.id, product.name, product.category, product.spec, product.rateCents, product.image, index + 1],
      );
    }
    for (const unit of units) {
      await client.query("INSERT INTO units (tag, product_id) VALUES ($1, $2)", [unit.tag, unit.productId]);
    }

    // Rental #1042: quoted at catalog rates ($85 + $140) x 2 days = $450, accepted, and picked up.
    await client.query(
      `INSERT INTO rentals (id, company_id, requested_by, start_date, end_date, status, quoted_total_cents,
                            quoted_at, quoted_by, decided_at, picked_up_at, picked_up_by)
       VALUES (1042, 'harborline', 'user_avery', '2026-12-20', '2026-12-21', 'picked_up', 45000,
               now() - interval '3 days', 'user_dana', now() - interval '2 days', now() - interval '1 day', 'user_sam')`,
    );
    await client.query(
      `INSERT INTO rental_lines (rental_id, product_id, product_name, quantity, quoted_daily_rate_cents) VALUES
         (1042, 'camera', 'Sony FX30 Camera', 1, 8500),
         (1042, 'stream', 'Livestream Kit', 1, 14000)`,
    );
    await client.query(
      `INSERT INTO rental_assignments (rental_id, product_id, unit_tag, period, verified_at, picked_up_at) VALUES
         (1042, 'camera', 'CAM-014', daterange('2026-12-20', '2026-12-21', '[]'), now() - interval '1 day', now() - interval '1 day'),
         (1042, 'stream', 'LIVE-003', daterange('2026-12-20', '2026-12-21', '[]'), now() - interval '1 day', now() - interval '1 day')`,
    );
    await client.query("COMMIT");
    log(`seeded ${companies.length} companies, ${users.length} sign-ins, ${units.length} units, and rental #1042`);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

if (import.meta.filename === path.resolve(process.argv[1] ?? "")) {
  seed().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
